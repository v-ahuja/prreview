# Native review implementation

Implements the [native Mac review plan](native-mac-review-plan.md) on `native-mac-review`. The native executable is in `macos`; `app/src/sharing` remains a Fetch/Web Crypto backend shared by Node and Supabase. Existing local web/CLI commands and legacy hosted version URLs are preserved.

## Runtime setup

Apply both private migrations in order, with migration credentials:

1. `supabase/migrations/20261031000000_private_sharing.sql`
2. `supabase/migrations/20261213000000_native_review.sql`

The second migration adds device pairing, OAuth state, refresh families, immutable scoped snapshots, publication attempts, review action retries and billing history. It enables `btree_gist` in `extensions` for nonoverlapping owner/seat intervals. It does not upload local files or rewrite legacy jobs. Upgrade the API and migrations together. The updated fixture seeder requires both migrations.

Continue using a dedicated login inheriting `walkthrough_backend` via the transaction pooler, separate from the migration owner. Its explicit grants now support the API's writes, while billing administration remains read-only. `anon`, `authenticated` and `PUBLIC` have no private schema/table/function access. Do not add the schema to the Data API, Realtime or Storage.

Configure these **backend-only** values:

```text
SHARING_DATABASE_URL=postgresql://DEDICATED_RUNTIME_LOGIN@POOLER/postgres?sslmode=require
SHARING_ENCRYPTION_KEY=<32 random bytes encoded as base64>
SHARING_VIEWER_ORIGIN=https://walkthrough.example
SHARING_API_ORIGIN=https://api.walkthrough.example
SHARING_GITHUB_CLIENT_ID=<GitHub App client ID>
SHARING_GITHUB_CLIENT_SECRET=<GitHub App client secret>
SHARING_WEBHOOK_SECRET=<GitHub App webhook signing secret>
```

The origins are placeholders and must be exact origins without trailing slashes. Use related custom domains for cookie sessions (for example `walkthrough.example` and `api.walkthrough.example`); cross-site third-party cookie restrictions make unrelated default hosting domains unreliable for browser sign-in. The Supabase function's full client URL is `SHARING_API_ORIGIN/functions/v1/sharing`, while the origin variable excludes that path. Configure the GitHub App callback as that full function URL plus `/auth/callback`. The Node callback is `SHARING_API_ORIGIN/auth/callback`.

GitHub App permissions: repository metadata/content read, pull requests read/write and issues read/write. Applying suggestions additionally needs content write on the source repository; a fork's permissions are checked separately. Readers must be covered by the app/user repository intersection. No installation token substitutes for the reader's user token.

Deploy the Edge function with `supabase functions deploy sharing`, using the configured secrets. The function uses explicit application session middleware with `verify_jwt=false`; it does not use Supabase Auth or client-facing database credentials. Node fallback:

```sh
cd app
node src/sharing-server.js
```

For the hosted browser reader:

```sh
cd app
npm run build
SHARING_API_URL=https://api.walkthrough.example npm run sharing:viewer
```

For Edge, set `SHARING_API_URL` to the full function URL. Place the Node reader behind TLS or serve `public/sharing.html` and `public/vendor` statically with `/w/UUID` falling back to that HTML. Provide `/sharing-config.json` as `{"api":"FULL_API_URL"}`. It contains only a public service URL. The supplied reader server adds a restrictive CSP and origin-specific API connection permission. The API sets no-store and never puts credentials in links. A version link remains independent of its author's laptop.

## API

All protected reads and writes resolve current GitHub user access and installation coverage first. Repository identity comes from the PR's **base** repository, including forks. The individual release permits a read-authorized user to publish. Only GitHub permissions constrain review actions. Future seat checks are marked, inactive, at the write boundary.

| Routes | Contract |
| --- | --- |
| `GET /auth/login`, `GET /auth/callback` | Single-use expiring OAuth state, browser state cookie, PKCE, encrypted provider tokens; fixed viewer return paths only |
| `POST /auth/device`, `POST /auth/device/token` | Short-lived device/verifier challenge, five-second polling and address/global limits |
| `GET /auth/device/verify`, `POST /auth/device/approve` | Signed-in browser, explicit code approval and CSRF |
| `POST /auth/refresh`, `POST /auth/logout` | Fifteen-minute access sessions; atomic rotating refresh family with a fixed thirty-day maximum; reuse revokes the family |
| `GET /v1/me`, `GET /v1/repositories`, `GET /v1/pulls?owner=...&repo=...` | Current identity and authorized PR discovery |
| `GET /v1/pulls/OWNER/REPO/NUMBER` | Current description, commits, files, conversation/review state and viewed files |
| `GET /v1/pulls/OWNER/REPO/NUMBER/code` | Text from an allowed current changed-file side at the pinned SHA |
| `POST /v1/pulls/OWNER/REPO/NUMBER/actions` | Review operations with expected head and persisted UUID `Idempotency-Key` |
| `POST /v1/pulls/OWNER/REPO/NUMBER/publish-context` | Authoritative snapshot and changed-file manifest for full/since/range scopes |
| `GET/POST /v1/pulls/OWNER/REPO/NUMBER/walkthroughs` | Paginated history or bounded immutable publication; POST requires UUID `Idempotency-Key` |
| `GET /v1/walkthroughs/UUID`, `.../code` | Live authorization before content or source is loaded |
| `DELETE /v1/walkthroughs/UUID` | Current admin, or original publisher with current push permission |

Publication quota and retry records share a database transaction; one publisher/key identifies one exact envelope. Changed content with an old key conflicts. Review actions also serialize by user/key and persist results. Creation operations include an invisible retry marker on GitHub so a successful external write can be found if the following database commit fails. GitHub and Postgres do not share a distributed transaction; an upstream timeout still requires a retry with the original action key. Suggestion commits carry a commit-message marker and advance refs with `force:false`.

Scopes pin base, head, merge base and exact comparison endpoints separately. A scoped start must be the compare's actual ancestor; the API rejects a GitHub merge-base substitution after history changes. Since-review baselines remain private client state. Missing historical commits fail visibly. Publications accept at most 200 changed files and 2 MiB; source files have a 1 MB text limit. Validation attests structure and authoritative snapshot/path identity, **not** independent model prose accuracy or complete diff-excerpt verification. Locally generated results still pass the existing complete-diff validator.

## Billing and private data

Accounts have internal UUIDs. Verified owner mappings use numeric organization IDs and nonoverlapping effective intervals; one account can cover multiple organizations. Membership and dated seats count one user per account, with overlapping assignments rejected. Successful publication/review usage records retain the account resolved at event time. Personal use and pre-onboarding use work without an account. Seat enforcement, payment collection and billing-admin workflows remain inactive/deferred as planned. Owner verification and billing administration use migration/operator access until their later onboarding workflow exists.

Mac Keychain contains only its service-specific application session. The backend serializes provider-token refreshes; model subprocesses receive neither those tokens nor infrastructure credentials. A one-shot local bridge reuses the existing local verifier. Public artifacts allowlist prose and reconstruct source evidence server-side; scratch files, conversations, selected images and raw local state are excluded.

## Release checks

Automated checks cover the old local/web/hosted entry points, private grants, legacy preservation, publication concurrency/conflicts, device proof/approval/replay, refresh-family reuse, browser CSRF, scoped source identity, review anchors, non-forced suggestion batching, billing transfer history and shared Markdown fixtures. Swift core tests cover diff coordinates, payload allowlisting, local identity isolation and typed GitHub decoding. CI builds and packages the Mac target.

Before a production rollout, use a disposable repository and two real GitHub identities to exercise sign-in/pairing, approve/request-changes round trips, browser replies, suggestion commit attribution/branch protections, exact scope force-push behavior, current-permission revocation and the author's laptop being offline. Verify Supavisor role isolation and direct REST/GraphQL/RPC/Realtime denial on the chosen Supabase project. Exercise image-capable local Codex/Claude models, Keychain prompts, app restart/quit, native selection and accessibility on a Mac. Validate browser cookies on the final custom domains.

Configure the app's signed webhook URL as the API base plus `/webhooks/github`. The portable receiver verifies the raw-body HMAC, deduplicates deliveries and immediately revokes provider connections on authorization-revoked events. Installation/repository notifications queue reconciliation rather than deleting from historical installation IDs (which can change on transfers). Run `node app/scripts/reconcile-sharing.js` on a trusted backend scheduler, for example every five minutes, with `SHARING_DATABASE_URL`, `SHARING_GITHUB_APP_ID` and `SHARING_GITHUB_PRIVATE_KEY_FILE`. It inventories current installations/repositories before deleting removed live content; GitHub failures abort without purging. Any suspended installation defers deletion until a complete inventory can be established. Recent authorized reads/new publications are protected from an older inventory snapshot. Audited usage metadata remains separate from removed artifacts. Provision backup retention and expiry cleanup for OAuth/session/rate-limit records in deployment operations.

The environment used for implementation has no configured production Supabase project or GitHub App sign-in deployment. These live deployment and two-identity acceptance checks cannot be established by mocks or a compiler. Both webhook delivery and the reconciliation schedule must be configured in the deployment before relying on lifecycle retention guarantees. No production service is deployed by these changes.

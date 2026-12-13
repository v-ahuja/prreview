# Portable sharing and native review service

The original authenticated read spike now supports native sign-in, GitHub review operations, immutable publication, scoped history and the browser reader. The same Fetch/Web Crypto handler runs on Node and Supabase. See [the implementation and deployment notes](../docs/native-mac-review-implementation.md) for all routes, the **second migration**, OAuth/webhook configuration, least-privilege writes, browser setup and release checks. The [Mac README](../macos/README.md) covers building the native application.

Opaque application sessions are hashed, provider tokens are encrypted, local sessions rotate, and every protected operation checks live GitHub user/app access. Direct client roles have no private access. No model credentials or subprocess code enter the Edge dependency graph. Generation continues on the developer's installed CLI.

The original spike fixture and deployment background below remain useful. Apply both migrations and configure the additional OAuth, API-origin and webhook secrets from the implementation notes before enabling the native workflows. The runtime is no longer read-only; its grants are explicitly enumerated in the second migration. The original read-only deployment tests are retained alongside the new write/auth contract tests.

## Database setup

Use a dedicated test Supabase project first. Apply `migrations/20261031000000_private_sharing.sql` followed by `migrations/20261213000000_native_review.sql` with migration credentials. Existing Node tables and version IDs remain intact; the migration revokes their `anon`/`authenticated`/`PUBLIC` grants. It creates `walkthrough_private`, which must stay out of exposed Data API schemas, Realtime publications, and Storage. `config.toml` exposes only `public` and `graphql_public`.

The `walkthrough_backend` role is `NOLOGIN`; both migrations enumerate its private-table grants. Provision a separate login, using your secret manager for its password:

```sql
CREATE ROLE walkthrough_edge LOGIN INHERIT;
GRANT walkthrough_backend TO walkthrough_edge;
```

Set the login password securely, then use that role's **transaction pooler** connection string as `SHARING_DATABASE_URL`. For hosted Supavisor, the username includes the project reference (`walkthrough_edge.PROJECT_REF`); copy the host, port and database from the project's connection panel. Require TLS for remote database connections. Do not use the `postgres` owner, migration credentials, or a Supabase service-role key in the function. The Postgres client disables prepared statements and uses at most one connection per isolate, following [Supabase's Postgres integration guidance](https://supabase.com/docs/guides/functions/connect-to-postgres).

Default privileges apply to the migration owner. Continue using that owner for migrations or repeat the default-privilege rules for any additional object creators. PostgreSQL's global default EXECUTE grant on future functions is also revoked; a schema-only revoke cannot subtract it. Explicitly grant access for unrelated public RPCs if they are added later. The runtime role receives no automatic grants on future objects.

## Runtime configuration

Set these **backend-only** secrets:

```text
SHARING_DATABASE_URL=postgresql://walkthrough_edge.PROJECT_REF:...@POOLER:6543/postgres?sslmode=require
SHARING_ENCRYPTION_KEY=<32 cryptographically random bytes, base64 encoded>
SHARING_VIEWER_ORIGIN=https://walkthrough.example
```

`SHARING_VIEWER_ORIGIN` must be an exact origin without a trailing slash. Use a related API origin such as `https://api.walkthrough.example` for same-site secure browser cookies. Only this exact viewer origin receives credentialed CORS access; arbitrary and `null` origins are denied. Browser sessions use `__Host-walkthrough_session`, Secure, HttpOnly, Path=/, SameSite=Lax, without a Domain attribute. The API issues browser cookies through its GitHub App OAuth flow.

`verify_jwt = false` is intentional: the handler checks application sessions instead of Supabase JWTs. It does not accept an anon key, publishable key, service key, or installation token as a user session. See [Supabase function authentication](https://supabase.com/docs/guides/functions/auth).

From the repository root, after selecting a test project:

```sh
supabase db push
supabase secrets set --env-file /absolute/private/sharing.env
supabase functions deploy sharing
```

Keep secret files outside the repository with owner-only permissions. The local runner strips `SHARING_*`, `SUPABASE_*`, and `WALKTHROUGH_SERVICE_*` environment variables in addition to its existing GitHub/database filters. Generation, local history, and chat do not require any sharing configuration.

The same API can run on Node with the same three environment variables:

```sh
cd app
node src/sharing-server.js
```

It listens on `127.0.0.1:3001` by default (`HOST` and `PORT` override this). Place it behind TLS for remote use. Its routes start at `/v1`, without the Supabase function prefix.

## Fixture and verification

The operator seeder requires `SHARING_MIGRATION_DATABASE_URL`, `SHARING_ENCRYPTION_KEY`, and a **GitHub App user access token** in `SHARING_GITHUB_USER_TOKEN`. It derives identity and the snapshot from GitHub, requires current write access, inserts a synthetic walkthrough, and saves two 15-minute application sessions in a new owner-readable file. It never prints tokens or uploads local history.

```sh
cd app
node scripts/seed-sharing-spike.js OWNER REPO PR_NUMBER /absolute/private/spike-session.json
```

Use the saved bearer token to request the fixture ID. For a browser check, install the saved cookie on the API host using a test browser's cookie controls, retaining Secure/HttpOnly/Path=/ and omitting Domain; call the API from the configured viewer with `credentials: 'include'`. Do not put tokens in URLs. Delete the synthetic fixture and sessions after testing; they do not belong in production history.

Automated checks:

```sh
cd app
npm test
SHARING_TEST_DATABASE_URL=postgresql://TEST_ADMIN@localhost/TEST_DB node --test test/sharing-db.test.js
```

The database test requires CREATEDB on a disposable cluster, creates a uniquely named database, applies the legacy and private migrations, exercises the runtime role, verifies client-role denial and future-object defaults, checks legacy result preservation, and drops its database. The URL's database is not altered. `anon`, `authenticated`, and `walkthrough_backend` roles may be created in that test cluster.

Before claiming the deployment spike complete, verify on the test Supabase project:

1. The function serves the seeded result for an authorized GitHub App user and denies an unrelated user. Remove access and verify the next request is denied. Verify a transient GitHub failure returns 503 without revealing the result.
2. Same-site cookie reads and exact-origin CORS work in a real browser behind the selected domains. Cross-origin requests fail.
3. Supavisor accepts the dedicated login; no owner credentials are needed. A direct REST/GraphQL/RPC request with `anon` or `authenticated` cannot expose private or legacy session/result data. No private table is in Realtime.
4. Local `open`/`serve` still generate and save without sharing configuration.

These live checks require a running Supabase stack/project and two GitHub identities; mocked HTTP and local PostgreSQL tests do not establish them. Rollback disables the new function and restores the original Node serving path; leave the private schema in place. No local JSON file or hosted generation-job table is rewritten.

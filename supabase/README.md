# Sharing runtime spike

This is the phase 1 foundation from [the design](../docs/local-generation-and-sharing.md). Generation continues to run in the existing local Codex or Claude CLI. The Edge entrypoint imports only Fetch/Web Crypto code and a Postgres adapter. It has no model credentials, subprocesses, filesystem access, generation jobs, or upload endpoint.

Implemented routes (under `/functions/v1/sharing` on Supabase):

- `GET /v1/me`
- `GET /v1/walkthroughs/{uuid}`
- `GET /v1/walkthroughs/{uuid}/code?file=changed/path&side=base|head`

Opaque application sessions are SHA-256 hashed in the database; provider tokens use AES-256-GCM encryption. A local bearer session and a browser cookie session have distinct kinds. Expired/revoked sessions fail closed. Every result and source read checks live GitHub user access, numeric repository identity, and the active user/app installation intersection before loading private content. Successful authorization is not cached. Errors suppress upstream bodies and database diagnostics; all responses use `Cache-Control: no-store`.

OAuth, refresh, device pairing, publication, sidecars, hosted discovery, and legacy backfill belong to subsequent phases. The schema and operator-only synthetic fixture make the read boundary testable before those features exist. Do not use the fixture seeder as a production login flow.

## Database setup

Use a dedicated test Supabase project first. Apply `migrations/20261031000000_private_sharing.sql` with migration credentials. Existing Node tables and version IDs remain intact; the migration revokes their `anon`/`authenticated`/`PUBLIC` grants. It creates `walkthrough_private`, which must stay out of exposed Data API schemas, Realtime publications, and Storage. `config.toml` exposes only `public` and `graphql_public`.

The `walkthrough_backend` role is `NOLOGIN` and has only SELECT on the four private tables. Provision a separate login, using your secret manager for its password:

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

`SHARING_VIEWER_ORIGIN` must be an exact origin without a trailing slash. Use a related API origin such as `https://api.walkthrough.example` for same-site secure browser cookies. Only this exact viewer origin receives credentialed CORS access; arbitrary and `null` origins are denied. Browser sessions use `__Host-walkthrough_session`, Secure, HttpOnly, Path=/, SameSite=Lax, without a Domain attribute. The API accepts already-issued cookies; issuance is deferred to phase 2.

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

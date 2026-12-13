-- Additive: legacy Node jobs, URLs and local files remain untouched.
ALTER TABLE walkthrough_private.github_connections ADD COLUMN refresh_cipher text;
ALTER TABLE walkthrough_private.github_connections ADD COLUMN refresh_expires_at timestamptz;

CREATE TABLE walkthrough_private.device_families (
  id uuid PRIMARY KEY, user_id bigint NOT NULL REFERENCES walkthrough_private.github_connections(user_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
ALTER TABLE walkthrough_private.app_sessions ADD COLUMN family_id uuid REFERENCES walkthrough_private.device_families(id);
CREATE TABLE walkthrough_private.refresh_tokens (
  token_hash text PRIMARY KEY, family_id uuid NOT NULL REFERENCES walkthrough_private.device_families(id) ON DELETE CASCADE,
  consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE walkthrough_private.device_pairings (
  device_hash text PRIMARY KEY, code_hash text NOT NULL UNIQUE, challenge text NOT NULL,
  expires_at timestamptz NOT NULL, next_poll_at timestamptz NOT NULL DEFAULT now(),
  user_id bigint REFERENCES walkthrough_private.github_connections(user_id) ON DELETE CASCADE,
  consumed_at timestamptz
);
CREATE TABLE walkthrough_private.oauth_states (
  state_hash text PRIMARY KEY, verifier_cipher text NOT NULL, expires_at timestamptz NOT NULL, return_path text
);
CREATE TABLE walkthrough_private.rate_limits (
  key text PRIMARY KEY, window_start timestamptz NOT NULL DEFAULT now(), count integer NOT NULL
);

ALTER TABLE walkthrough_private.pr_snapshots ADD COLUMN scope text NOT NULL DEFAULT 'full' CHECK(scope IN ('full','since','range'));
ALTER TABLE walkthrough_private.pr_snapshots ADD COLUMN start_sha text;
ALTER TABLE walkthrough_private.pr_snapshots ADD COLUMN end_sha text;
UPDATE walkthrough_private.pr_snapshots SET start_sha=merge_base_sha,end_sha=head_sha;
ALTER TABLE walkthrough_private.pr_snapshots ALTER COLUMN start_sha SET NOT NULL;
ALTER TABLE walkthrough_private.pr_snapshots ALTER COLUMN end_sha SET NOT NULL;
ALTER TABLE walkthrough_private.pr_snapshots ADD CHECK(start_sha ~ '^[a-f0-9]{40}$' AND end_sha ~ '^[a-f0-9]{40}$');
ALTER TABLE walkthrough_private.pr_snapshots DROP CONSTRAINT pr_snapshots_repo_id_number_base_sha_head_sha_key;
ALTER TABLE walkthrough_private.pr_snapshots ADD UNIQUE(repo_id,number,base_sha,head_sha,scope,start_sha,end_sha);

CREATE TABLE walkthrough_private.publication_attempts (
  publisher_id bigint NOT NULL, idempotency_key uuid NOT NULL, payload_digest text NOT NULL,
  version_id uuid NOT NULL REFERENCES walkthrough_private.walkthrough_versions(id),
  PRIMARY KEY(publisher_id,idempotency_key)
);
CREATE TABLE walkthrough_private.billing_accounts (
  id uuid PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE walkthrough_private.billing_owner_mappings (
  id uuid PRIMARY KEY, owner_id bigint NOT NULL, account_id uuid NOT NULL REFERENCES walkthrough_private.billing_accounts(id),
  verified_by bigint NOT NULL, starts_at timestamptz NOT NULL DEFAULT now(), ends_at timestamptz,
  CHECK(ends_at IS NULL OR ends_at > starts_at)
);
CREATE UNIQUE INDEX billing_one_current_owner ON walkthrough_private.billing_owner_mappings(owner_id) WHERE ends_at IS NULL;
CREATE TABLE walkthrough_private.billing_memberships (
  account_id uuid NOT NULL REFERENCES walkthrough_private.billing_accounts(id), user_id bigint NOT NULL,
  role text NOT NULL CHECK(role IN ('admin','member')), PRIMARY KEY(account_id,user_id)
);
CREATE TABLE walkthrough_private.seat_history (
  id uuid PRIMARY KEY, account_id uuid NOT NULL, user_id bigint NOT NULL,
  starts_at timestamptz NOT NULL DEFAULT now(), ends_at timestamptz,
  FOREIGN KEY(account_id,user_id) REFERENCES walkthrough_private.billing_memberships(account_id,user_id),
  CHECK(ends_at IS NULL OR ends_at > starts_at)
);
CREATE UNIQUE INDEX seat_one_current_user ON walkthrough_private.seat_history(account_id,user_id) WHERE ends_at IS NULL;
CREATE TABLE walkthrough_private.usage_events (
  id uuid PRIMARY KEY, user_id bigint NOT NULL, repo_id bigint NOT NULL, owner_id bigint NOT NULL,
  account_id uuid REFERENCES walkthrough_private.billing_accounts(id), action text NOT NULL,
  action_key text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,action_key)
);

-- Explicit grants only. Billing administration is deferred; the API cannot edit seats.
GRANT SELECT,INSERT,UPDATE ON walkthrough_private.github_connections, walkthrough_private.app_sessions,
  walkthrough_private.device_families, walkthrough_private.refresh_tokens, walkthrough_private.device_pairings,
  walkthrough_private.rate_limits TO walkthrough_backend;
GRANT SELECT,INSERT,DELETE ON walkthrough_private.oauth_states TO walkthrough_backend;
GRANT INSERT ON walkthrough_private.pr_snapshots, walkthrough_private.walkthrough_versions TO walkthrough_backend;
GRANT UPDATE(withdrawn_at) ON walkthrough_private.walkthrough_versions TO walkthrough_backend;
GRANT SELECT,INSERT ON walkthrough_private.publication_attempts, walkthrough_private.usage_events TO walkthrough_backend;
GRANT SELECT ON walkthrough_private.billing_accounts, walkthrough_private.billing_owner_mappings,
  walkthrough_private.billing_memberships, walkthrough_private.seat_history TO walkthrough_backend;
REVOKE ALL ON ALL TABLES IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;

CREATE TABLE walkthrough_private.review_actions (
  user_id bigint NOT NULL, action_key uuid NOT NULL, payload_digest text NOT NULL,
  result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,action_key)
);
GRANT SELECT,INSERT ON walkthrough_private.review_actions TO walkthrough_backend;
REVOKE ALL ON walkthrough_private.review_actions FROM PUBLIC, anon, authenticated;

-- Effective intervals may not overlap, including historical corrections.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
ALTER TABLE walkthrough_private.billing_owner_mappings ADD CONSTRAINT billing_owner_intervals
  EXCLUDE USING gist(owner_id extensions.gist_int8_ops WITH =, tstzrange(starts_at,ends_at,'[)') WITH &&);
ALTER TABLE walkthrough_private.seat_history ADD CONSTRAINT seat_intervals
  EXCLUDE USING gist(account_id extensions.gist_uuid_ops WITH =,user_id extensions.gist_int8_ops WITH =,tstzrange(starts_at,ends_at,'[)') WITH &&);

ALTER TABLE walkthrough_private.publication_attempts DROP CONSTRAINT publication_attempts_version_id_fkey;
ALTER TABLE walkthrough_private.publication_attempts ADD FOREIGN KEY(version_id) REFERENCES walkthrough_private.walkthrough_versions(id) ON DELETE CASCADE;
ALTER TABLE walkthrough_private.review_actions ADD COLUMN repo_id bigint NOT NULL;
CREATE TABLE walkthrough_private.repository_observations(repo_id bigint PRIMARY KEY,installation_id bigint NOT NULL,observed_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE walkthrough_private.lifecycle_deliveries(id uuid PRIMARY KEY,received_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz);
GRANT SELECT,INSERT,UPDATE ON walkthrough_private.repository_observations,walkthrough_private.lifecycle_deliveries TO walkthrough_backend;
GRANT DELETE ON walkthrough_private.pr_snapshots,walkthrough_private.review_actions TO walkthrough_backend;
REVOKE ALL ON walkthrough_private.repository_observations,walkthrough_private.lifecycle_deliveries FROM PUBLIC,anon,authenticated;

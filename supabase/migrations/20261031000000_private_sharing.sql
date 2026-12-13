-- Apply with migration credentials, never the Edge runtime role.
CREATE SCHEMA IF NOT EXISTS walkthrough_private;
REVOKE ALL ON SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'walkthrough_backend') THEN
    CREATE ROLE walkthrough_backend NOLOGIN NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA walkthrough_private TO walkthrough_backend;
ALTER DEFAULT PRIVILEGES IN SCHEMA walkthrough_private REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA walkthrough_private REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
-- Function EXECUTE is granted to PUBLIC globally by PostgreSQL. A per-schema
-- REVOKE cannot subtract that global default; revoke it for the migration owner.
ALTER DEFAULT PRIVILEGES REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA walkthrough_private REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

CREATE TABLE walkthrough_private.github_connections (
  user_id bigint PRIMARY KEY,
  login text NOT NULL,
  token_cipher text NOT NULL,
  token_expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE walkthrough_private.app_sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES walkthrough_private.github_connections(user_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('browser', 'local')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE walkthrough_private.pr_snapshots (
  id uuid PRIMARY KEY,
  repo_id bigint NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  installation_id bigint NOT NULL,
  owner text NOT NULL,
  repo text NOT NULL,
  base_sha text NOT NULL CHECK (base_sha ~ '^[a-f0-9]{40}$'),
  head_sha text NOT NULL CHECK (head_sha ~ '^[a-f0-9]{40}$'),
  merge_base_sha text NOT NULL CHECK (merge_base_sha ~ '^[a-f0-9]{40}$'),
  files jsonb NOT NULL CHECK (jsonb_typeof(files) = 'array' AND jsonb_array_length(files) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, number, base_sha, head_sha)
);

CREATE TABLE walkthrough_private.walkthrough_versions (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES walkthrough_private.pr_snapshots(id) ON DELETE CASCADE,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  result jsonb NOT NULL,
  reported_runner text NOT NULL,
  reported_model text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('local', 'legacy', 'hosted')),
  validation_level text NOT NULL,
  publisher_id bigint,
  publisher_login text,
  generated_at timestamptz,
  published_at timestamptz NOT NULL DEFAULT now(),
  payload_digest text NOT NULL,
  withdrawn_at timestamptz
);
CREATE INDEX walkthrough_versions_snapshot ON walkthrough_private.walkthrough_versions(snapshot_id, published_at DESC, id DESC);

-- Runtime cannot insert or alter artifacts in the read-only deployment spike.
GRANT SELECT ON walkthrough_private.github_connections, walkthrough_private.app_sessions,
  walkthrough_private.pr_snapshots, walkthrough_private.walkthrough_versions TO walkthrough_backend;

REVOKE ALL ON ALL TABLES IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA walkthrough_private FROM PUBLIC, anon, authenticated;

-- Existing Node tables remain intact, but must not become a Data API back door.
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['sessions','runs','pulls','installations','repository_settings','review_marks','webhook_deliveries'] LOOP
    IF to_regclass('public.' || name) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', name);
    END IF;
  END LOOP;
END $$;

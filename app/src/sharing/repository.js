// The small read repository contract is deliberately independent of pg/postgres.js.
// query(sql, values) returns {rows}; content is loaded only after authorization.
export function sharingRepository(db) {
  return {
    async session(tokenHash) {
      const { rows } = await db.query(`SELECT s.kind, s.expires_at, s.revoked_at, c.user_id, c.login,
        c.token_cipher, c.token_expires_at, c.revoked_at AS connection_revoked_at
        FROM walkthrough_private.app_sessions s JOIN walkthrough_private.github_connections c USING(user_id)
        WHERE s.token_hash=$1`, [tokenHash]);
      return rows[0] || null;
    },
    async metadata(id) {
      const { rows } = await db.query(`SELECT v.id, s.repo_id, s.number, s.installation_id
        FROM walkthrough_private.walkthrough_versions v JOIN walkthrough_private.pr_snapshots s ON s.id=v.snapshot_id
        WHERE v.id=$1 AND v.withdrawn_at IS NULL`, [id]);
      const row = rows[0];
      return row ? { id: row.id, repoId: String(row.repo_id), number: row.number, installationId: String(row.installation_id) } : null;
    },
    async version(id) {
      const { rows } = await db.query(`SELECT v.id, v.result, v.reported_runner, v.reported_model, v.origin,
        v.validation_level, v.publisher_login, v.published_at, v.generated_at,
        s.base_sha, s.head_sha, s.merge_base_sha, s.files
        FROM walkthrough_private.walkthrough_versions v JOIN walkthrough_private.pr_snapshots s ON s.id=v.snapshot_id
        WHERE v.id=$1 AND v.withdrawn_at IS NULL`, [id]);
      const row = rows[0];
      return row ? { id: row.id, result: row.result, baseSha: row.base_sha, headSha: row.head_sha,
        mergeBaseSha: row.merge_base_sha, files: row.files, publishedAt: row.published_at, generatedAt: row.generated_at,
        provenance: { origin: row.origin, validation: row.validation_level, publisher: row.publisher_login,
          reportedRunner: row.reported_runner, reportedModel: row.reported_model } } : null;
    }
  };
}

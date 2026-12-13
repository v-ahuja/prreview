// The small read repository contract is deliberately independent of pg/postgres.js.
// query(sql, values) returns {rows}; content is loaded only after authorization.
import { fail } from './errors.js';
import { canonicalJson } from './contracts.js';
import { randomToken, hash } from './crypto.js';

export function sharingRepository(db) {
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0] || null;
  const atomic = fn => db.transaction(fn);
  return {
    // OAuth code exchanges and provider refreshes are serialized under a row lock.
    async connection(userId, work) {
      return atomic(async tx => {
        const row = (await tx.query('SELECT * FROM walkthrough_private.github_connections WHERE user_id=$1 FOR UPDATE', [userId])).rows[0];
        return work(row, async value => tx.query(`UPDATE walkthrough_private.github_connections SET
          token_cipher=$2,refresh_cipher=$3,token_expires_at=$4,refresh_expires_at=$5,revoked_at=$6 WHERE user_id=$1`,
        [userId, value.token_cipher, value.refresh_cipher, value.token_expires_at, value.refresh_expires_at, value.revoked_at || null]));
      });
    },
    async saveConnection(user) {
      await db.query(`INSERT INTO walkthrough_private.github_connections(user_id,login,token_cipher,refresh_cipher,token_expires_at,refresh_expires_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET login=$2,token_cipher=$3,refresh_cipher=$4,
        token_expires_at=$5,refresh_expires_at=$6,revoked_at=NULL`,
      [user.id, user.login, user.token_cipher, user.refresh_cipher, user.token_expires_at, user.refresh_expires_at]);
    },
    async rate(key, limit, seconds) {
      const row = await one(`INSERT INTO walkthrough_private.rate_limits(key,count) VALUES($1,1)
        ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.window_start < now()-($2*interval '1 second') THEN 1 ELSE rate_limits.count+1 END,
        window_start=CASE WHEN rate_limits.window_start < now()-($2*interval '1 second') THEN now() ELSE rate_limits.window_start END RETURNING count`, [key, seconds]);
      if (row.count > limit) fail(429, 'Too many requests. Try again later.');
    },
    async oauthStart(state, cipher, returnPath) { await db.query(`INSERT INTO walkthrough_private.oauth_states(state_hash,verifier_cipher,expires_at,return_path) VALUES($1,$2,now()+interval '10 minutes',$3)`, [state, cipher, returnPath || null]); },
    async oauthConsume(state) { return one('DELETE FROM walkthrough_private.oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING *', [state]); },
    async pairStart(device, code, challenge) {
      await db.query(`INSERT INTO walkthrough_private.device_pairings(device_hash,code_hash,challenge,expires_at)
        VALUES($1,$2,$3,now()+interval '10 minutes')`, [device, code, challenge]);
    },
    async pairApprove(code, userId) {
      const row = await one(`UPDATE walkthrough_private.device_pairings SET user_id=$2
        WHERE code_hash=$1 AND expires_at>now() AND consumed_at IS NULL AND user_id IS NULL RETURNING device_hash`, [code, userId]);
      if (!row) fail(422, 'The code expired or was already approved. Start again in the Mac app.');
    },
    async pairPoll(device, challenge) {
      const outcome = await atomic(async tx => {
        const row = (await tx.query('SELECT * FROM walkthrough_private.device_pairings WHERE device_hash=$1 FOR UPDATE', [device])).rows[0];
        if (!row || row.challenge !== challenge || row.consumed_at || new Date(row.expires_at) <= new Date()) return { error: 401 };
        if (new Date(row.next_poll_at) > new Date()) return { error: 429 };
        await tx.query("UPDATE walkthrough_private.device_pairings SET next_poll_at=now()+interval '5 seconds' WHERE device_hash=$1", [device]);
        if (!row.user_id) return { error: 428 };
        await tx.query('UPDATE walkthrough_private.device_pairings SET consumed_at=now() WHERE device_hash=$1', [device]);
        return issueLocal(tx, row.user_id);
      });
      if (outcome.error) fail(outcome.error, outcome.error === 428 ? 'Waiting for browser approval.' : 'Pairing expired or polling too quickly.');
      return outcome;
    },
    async browserSession(tokenHash, userId) {
      await db.query("INSERT INTO walkthrough_private.app_sessions(token_hash,user_id,kind,expires_at) VALUES($1,$2,'browser',now()+interval '12 hours')", [tokenHash,userId]);
    },
    async refresh(tokenHash) {
      const result = await atomic(async tx => {
        const row = (await tx.query(`SELECT r.*,f.user_id,f.expires_at,f.revoked_at FROM walkthrough_private.refresh_tokens r
          JOIN walkthrough_private.device_families f ON f.id=r.family_id WHERE r.token_hash=$1 FOR UPDATE OF f,r`, [tokenHash])).rows[0];
        if (!row || row.revoked_at || new Date(row.expires_at) <= new Date()) return null;
        if (row.consumed_at) {
          await tx.query('UPDATE walkthrough_private.device_families SET revoked_at=now() WHERE id=$1', [row.family_id]);
          return null; // Commit reuse revocation before returning an error.
        }
        await tx.query('UPDATE walkthrough_private.refresh_tokens SET consumed_at=now() WHERE token_hash=$1', [tokenHash]);
        return issueLocal(tx, row.user_id, row.family_id);
      });
      if (!result) fail(401, 'Sign in to sharing again.');
      return result;
    },
    async logout(tokenHash, familyId) {
      await db.query('UPDATE walkthrough_private.app_sessions SET revoked_at=now() WHERE token_hash=$1', [tokenHash]);
      if (familyId) await db.query('UPDATE walkthrough_private.device_families SET revoked_at=now() WHERE id=$1', [familyId]);
    },
    async session(tokenHash) {
      const { rows } = await db.query(`SELECT s.kind, s.expires_at, s.revoked_at, s.family_id, f.revoked_at AS family_revoked_at,
        f.expires_at AS family_expires_at, c.user_id, c.login,
        c.token_cipher, c.token_expires_at, c.revoked_at AS connection_revoked_at
        FROM walkthrough_private.app_sessions s JOIN walkthrough_private.github_connections c USING(user_id)
        LEFT JOIN walkthrough_private.device_families f ON f.id=s.family_id WHERE s.token_hash=$1`, [tokenHash]);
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
        s.base_sha, s.head_sha, s.merge_base_sha, s.files, s.scope, s.start_sha, s.end_sha
        FROM walkthrough_private.walkthrough_versions v JOIN walkthrough_private.pr_snapshots s ON s.id=v.snapshot_id
        WHERE v.id=$1 AND v.withdrawn_at IS NULL`, [id]);
      const row = rows[0];
      return row ? { id: row.id, result: row.result, baseSha: row.base_sha, headSha: row.head_sha,
        mergeBaseSha: row.merge_base_sha, files: row.files, scope: row.scope, startSha: row.start_sha, endSha: row.end_sha,
        publishedAt: row.published_at, generatedAt: row.generated_at,
        provenance: { origin: row.origin, validation: row.validation_level, publisher: row.publisher_login,
          reportedRunner: row.reported_runner, reportedModel: row.reported_model } } : null;
    },
    async register(snapshot) {
      return mapSnapshot(await one(`INSERT INTO walkthrough_private.pr_snapshots(id,repo_id,number,installation_id,owner,repo,base_sha,head_sha,merge_base_sha,files,scope,start_sha,end_sha)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT(repo_id,number,base_sha,head_sha,scope,start_sha,end_sha) DO NOTHING RETURNING *`,
      [crypto.randomUUID(),snapshot.repoId,snapshot.number,snapshot.installationId,snapshot.owner,snapshot.repo,snapshot.baseSha,snapshot.headSha,
        snapshot.mergeBaseSha,JSON.stringify(snapshot.files),snapshot.scope || 'full',snapshot.startSha || snapshot.mergeBaseSha,snapshot.endSha || snapshot.headSha]) ||
        await one(`SELECT * FROM walkthrough_private.pr_snapshots WHERE repo_id=$1 AND number=$2 AND base_sha=$3 AND head_sha=$4 AND scope=$5 AND start_sha=$6 AND end_sha=$7`,
        [snapshot.repoId,snapshot.number,snapshot.baseSha,snapshot.headSha,snapshot.scope || 'full',snapshot.startSha || snapshot.mergeBaseSha,snapshot.endSha || snapshot.headSha]));
    },
    async snapshot(id) { return mapSnapshot(await one('SELECT * FROM walkthrough_private.pr_snapshots WHERE id=$1', [id])); },
    async list(repoId, number, before) {
      return (await db.query(`SELECT v.id,v.published_at AS "publishedAt",v.publisher_login AS publisher,s.base_sha AS "baseSha",
        s.head_sha AS "headSha",s.scope,s.start_sha AS "startSha",s.end_sha AS "endSha" FROM walkthrough_private.walkthrough_versions v
        JOIN walkthrough_private.pr_snapshots s ON s.id=v.snapshot_id WHERE s.repo_id=$1 AND s.number=$2 AND v.withdrawn_at IS NULL
        AND ($3::uuid IS NULL OR (v.published_at,v.id)<(SELECT published_at,id FROM walkthrough_private.walkthrough_versions WHERE id=$3))
        ORDER BY v.published_at DESC,v.id DESC LIMIT 50`, [repoId,number,before || null])).rows;
    },
    async publish({ identity, access, snapshot, input, result, digest, key }) {
      return atomic(async tx => {
        // Serialize per publisher+repository: idempotency and quota share a transaction.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`publish:${identity.user_id}`]);
        const previous = (await tx.query('SELECT * FROM walkthrough_private.publication_attempts WHERE publisher_id=$1 AND idempotency_key=$2', [identity.user_id,key])).rows[0];
        if (previous) { if (previous.payload_digest !== digest) fail(409, 'Idempotency key already used for different content.'); return { id: previous.version_id, reused: true }; }
        const count = (await tx.query(`SELECT count(*)::int AS count FROM walkthrough_private.walkthrough_versions v JOIN walkthrough_private.pr_snapshots s ON s.id=v.snapshot_id
          WHERE v.publisher_id=$1 AND s.repo_id=$2 AND v.published_at>now()-interval '24 hours'`, [identity.user_id,access.repoId])).rows[0].count;
        if (count >= 20) fail(429, 'Publication quota reached. Try again tomorrow.');
        const id = crypto.randomUUID();
        await tx.query(`INSERT INTO walkthrough_private.walkthrough_versions(id,snapshot_id,schema_version,result,reported_runner,reported_model,origin,validation_level,publisher_id,publisher_login,generated_at,payload_digest)
          VALUES($1,$2,1,$3,$4,$5,'local','structure_and_snapshot',$6,$7,$8,$9)`,
        [id,snapshot.id,JSON.stringify(result),input.runner,input.model,identity.user_id,identity.login,input.generatedAt,digest]);
        await tx.query('INSERT INTO walkthrough_private.publication_attempts VALUES($1,$2,$3,$4)', [identity.user_id,key,digest,id]);
        await recordUsage(tx,identity.user_id,access,'publish',`publish:${id}`);
        return { id, reused: false };
      });
    },
    async withdraw(id, userId, canManage) {
      const version = await one('SELECT publisher_id FROM walkthrough_private.walkthrough_versions WHERE id=$1', [id]);
      if (!version || !canManage(version.publisher_id, userId)) fail(404, 'Not found.');
      await db.query('UPDATE walkthrough_private.walkthrough_versions SET withdrawn_at=now() WHERE id=$1', [id]);
    },
    async reviewAction({identity,access,key,input,work}) {
      const digest=await hash(canonicalJson(input));
      return atomic(async tx=> {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`review:${identity.user_id}:${key}`]);
        const previous=(await tx.query('SELECT * FROM walkthrough_private.review_actions WHERE user_id=$1 AND action_key=$2',[identity.user_id,key])).rows[0];
        if (previous) {if(previous.payload_digest!==digest) fail(409,'Action key already used for different content.');return previous.result;}
        const result=await work();
        await tx.query('INSERT INTO walkthrough_private.review_actions(user_id,action_key,payload_digest,result,repo_id) VALUES($1,$2,$3,$4,$5)',[identity.user_id,key,digest,JSON.stringify(result ?? null),access.repoId]);
        await recordUsage(tx,identity.user_id,access,'review',`review:${key}`);
        return result;
      });
    },
    async observeAccess(access) {
      await db.query(`INSERT INTO walkthrough_private.repository_observations(repo_id,installation_id) VALUES($1,$2)
        ON CONFLICT(repo_id) DO UPDATE SET installation_id=$2,observed_at=now()`,[access.repoId,access.installationId]);
    },
    async queueReconciliation(delivery) {
      await db.query('INSERT INTO walkthrough_private.lifecycle_deliveries(id) VALUES($1) ON CONFLICT DO NOTHING',[delivery]);
    },
    async revokeConnection(userId,delivery) {
      await atomic(async tx=> {
        const inserted=await tx.query('INSERT INTO walkthrough_private.lifecycle_deliveries(id,processed_at) VALUES($1,now()) ON CONFLICT DO NOTHING RETURNING id',[delivery]);
        if(!inserted.rows.length)return;
        await tx.query('UPDATE walkthrough_private.github_connections SET revoked_at=now() WHERE user_id=$1',[userId]);
        await tx.query('UPDATE walkthrough_private.device_families SET revoked_at=now() WHERE user_id=$1',[userId]);
        await tx.query('UPDATE walkthrough_private.app_sessions SET revoked_at=now() WHERE user_id=$1',[userId]);
      });
    },
    async reconcile({repoIds,suspendedInstallations,startedAt}) {
      if(suspendedInstallations.length)return {removed:0,deferred:true};
      return atomic(async tx=> {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('sharing-reconciliation',0))");
        const removed=(await tx.query(`SELECT DISTINCT s.repo_id FROM walkthrough_private.pr_snapshots s
          LEFT JOIN walkthrough_private.repository_observations o ON o.repo_id=s.repo_id
          WHERE NOT(s.repo_id=ANY($1::bigint[])) AND NOT(s.installation_id=ANY($2::bigint[]))
          AND s.created_at<$3 AND (o.observed_at IS NULL OR o.observed_at<$3)`,[repoIds,suspendedInstallations,startedAt])).rows.map(r=>String(r.repo_id));
        await tx.query('DELETE FROM walkthrough_private.review_actions WHERE repo_id=ANY($1::bigint[])',[removed]);
        await tx.query('DELETE FROM walkthrough_private.pr_snapshots WHERE repo_id=ANY($1::bigint[])',[removed]);
        await tx.query('UPDATE walkthrough_private.lifecycle_deliveries SET processed_at=now() WHERE processed_at IS NULL AND received_at<$1',[startedAt]);
        return {removed:removed.length};
      });
    },
    async usage(userId,access,action,key) { await recordUsage(db,userId,access,action,key); }
  };
}

function mapSnapshot(row) {
  return row && { id: row.id,repoId: String(row.repo_id),number: row.number,installationId: String(row.installation_id),
    baseSha: row.base_sha,headSha: row.head_sha,mergeBaseSha: row.merge_base_sha,files: row.files,scope: row.scope,startSha: row.start_sha,endSha: row.end_sha };
}
async function issueLocal(tx,userId,familyId = crypto.randomUUID()) {
  const accessToken = randomToken(), refreshToken = randomToken();
  await tx.query("INSERT INTO walkthrough_private.device_families(id,user_id,expires_at) VALUES($1,$2,now()+interval '30 days') ON CONFLICT(id) DO NOTHING", [familyId,userId]);
  await tx.query("INSERT INTO walkthrough_private.app_sessions(token_hash,user_id,kind,expires_at,family_id) VALUES($1,$2,'local',now()+interval '15 minutes',$3)", [await hash(accessToken),userId,familyId]);
  await tx.query('INSERT INTO walkthrough_private.refresh_tokens(token_hash,family_id) VALUES($1,$2)', [await hash(refreshToken),familyId]);
  return { accessToken,refreshToken,expiresIn: 900 };
}
async function recordUsage(tx,userId,access,action,key) {
  await tx.query(`INSERT INTO walkthrough_private.usage_events(id,user_id,repo_id,owner_id,account_id,action,action_key)
    SELECT $1,$2,$3,$4,CASE WHEN $7='Organization' THEN (SELECT account_id FROM walkthrough_private.billing_owner_mappings WHERE owner_id=$4 AND ends_at IS NULL) ELSE NULL END,$5,$6
    ON CONFLICT(user_id,action_key) DO NOTHING`, [crypto.randomUUID(),userId,access.repoId,access.ownerId,action,key,access.ownerType || 'User']);
}

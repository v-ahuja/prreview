import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { database } from '../src/db.js';
import { sharingRepository } from '../src/sharing/repository.js';
import { sharingHandler } from '../src/sharing/handler.js';
import { hash, encrypt, randomToken } from '../src/sharing/crypto.js';

// Requires CREATEDB on a disposable PostgreSQL cluster. Never mutates the database
// named in the URL: every run creates and drops its own database.
test('private migration, least-privilege role, legacy preservation, and authorized fixture read',
  { skip: !process.env.SHARING_TEST_DATABASE_URL }, async () => {
    const admin = database(process.env.SHARING_TEST_DATABASE_URL);
    const name = `sharing_test_${randomUUID().replaceAll('-', '')}`;
    let db;
    try {
      for (const role of ['anon', 'authenticated']) await admin.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role} NOLOGIN; END IF;
      END $$`);
      await admin.query(`CREATE DATABASE ${name}`);
      const url = new URL(process.env.SHARING_TEST_DATABASE_URL); url.pathname = `/${name}`;
      db = database(url.toString());
      for (const file of ['001_init.sql', '002_workspace.sql', '003_manual_review.sql'])
        await db.query(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
      await db.query("INSERT INTO installations(id) VALUES(200)");
      await db.query("INSERT INTO pulls(repo_id, number, owner, repo, installation_id, title, private, base_sha, head_sha) VALUES(100,1,'team','repo',200,'Legacy',true,'oldbase','oldhead')");
      const legacyId = randomUUID();
      await db.query("INSERT INTO runs(id,repo_id,number,base_sha,head_sha,status,result) VALUES($1,100,1,'oldbase','oldhead','ready','{\"legacy\":true}')", [legacyId]);
      await db.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon, authenticated');
      await db.query(await readFile(new URL('../../supabase/migrations/20261031000000_private_sharing.sql', import.meta.url), 'utf8'));
      await db.query(await readFile(new URL('../../supabase/migrations/20261213000000_native_review.sql', import.meta.url), 'utf8'));
      assert.equal((await db.query('SELECT result FROM runs WHERE id=$1', [legacyId])).rows[0].result.legacy, true);
      for (const role of ['anon', 'authenticated']) {
        assert.equal((await db.query("SELECT has_schema_privilege($1,'walkthrough_private','USAGE') AS allowed", [role])).rows[0].allowed, false);
        for (const table of ['github_connections', 'app_sessions', 'pr_snapshots', 'walkthrough_versions']) {
          const row = (await db.query('SELECT has_table_privilege($1,$2,\'SELECT\') AS allowed', [role, `walkthrough_private.${table}`])).rows[0];
          assert.equal(row.allowed, false);
        }
        for (const table of ['sessions', 'runs', 'pulls', 'installations', 'repository_settings', 'review_marks', 'webhook_deliveries'])
          assert.equal((await db.query('SELECT has_table_privilege($1,$2,\'SELECT\') AS allowed', [role, `public.${table}`])).rows[0].allowed, false);
      }
      await db.query('CREATE TABLE walkthrough_private.future_private_table(secret text)');
      await db.query("CREATE FUNCTION walkthrough_private.future_private_function() RETURNS text LANGUAGE sql AS $$ SELECT 'secret'::text $$");
      for (const role of ['anon', 'authenticated']) {
        assert.equal((await db.query("SELECT has_table_privilege($1,'walkthrough_private.future_private_table','SELECT') AS allowed", [role])).rows[0].allowed, false);
        assert.equal((await db.query("SELECT has_function_privilege($1,'walkthrough_private.future_private_function()','EXECUTE') AS allowed", [role])).rows[0].allowed, false);
      }
      const token = randomToken(), key = randomBytes(32).toString('base64'), snapshot = randomUUID(), version = randomUUID();
      await db.query('INSERT INTO walkthrough_private.github_connections(user_id,login,token_cipher) VALUES(42,$1,$2)', ['reader', await encrypt('github-user-token', key)]);
      await db.query("INSERT INTO walkthrough_private.app_sessions(token_hash,user_id,kind,expires_at) VALUES($1,42,'local',now()+interval '15 minutes')", [await hash(token)]);
      await db.query(`INSERT INTO walkthrough_private.pr_snapshots(id,repo_id,number,installation_id,owner,repo,base_sha,head_sha,merge_base_sha,files,start_sha,end_sha)
        VALUES($1,100,1,200,'team','repo',$2,$3,$2,$4,$2,$3)`, [snapshot, 'a'.repeat(40), 'b'.repeat(40), JSON.stringify([{ file: 'a.js', base: 'a.js', head: 'a.js' }])]);
      await db.query(`INSERT INTO walkthrough_private.walkthrough_versions(id,snapshot_id,schema_version,result,reported_runner,reported_model,origin,validation_level,payload_digest)
        VALUES($1,$2,1,'{"private":"fixture"}','codex','','local','structure_and_snapshot','fixture')`, [version, snapshot]);
      const client = await db.pool.connect();
      try {
        await client.query('SET ROLE walkthrough_backend');
        const repo = sharingRepository(client);
        assert.equal((await repo.session(await hash(token))).login, 'reader');
        assert.equal((await repo.metadata(version)).repoId, '100');
        await assert.rejects(client.query('DELETE FROM walkthrough_private.walkthrough_versions'), { code: '42501' });
        await assert.rejects(client.query('SELECT * FROM public.sessions'), { code: '42501' });
        let allowed = true;
        const handler = sharingHandler({ repository: repo, encryptionKey: key, viewerOrigin: 'https://viewer.example', github: {
          authorize: async (credential, target) => {
            assert.equal(credential, 'github-user-token');
            if (!allowed) return { repoId: '999', installationId: '200' };
            return { ...target, owner: 'team', repo: 'repo', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
          }
        } });
        const request = () => handler(new Request(`https://api.example/v1/walkthroughs/${version}`, { headers: { Authorization: `Bearer ${token}` } }));
        const response = await request();
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result, { private: 'fixture' });
        allowed = false;
        assert.equal((await request()).status, 404);
      } finally { await client.query('RESET ROLE'); client.release(); }
    } finally {
      if (db) await db.pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.pool.end();
    }
  });

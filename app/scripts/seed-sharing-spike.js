// Operator-only fixture seeding. Never imported by the API or local generator.
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { database, transaction } from '../src/db.js';
import { githubClient } from '../src/sharing/github.js';
import { encrypt, hash, randomToken } from '../src/sharing/crypto.js';
import { validatePublication, canonicalJson } from '../src/sharing/contracts.js';

const [owner, repo, rawNumber, output] = process.argv.slice(2);
const number = Number(rawNumber);
if (!owner || !repo || !Number.isSafeInteger(number) || number <= 0 || !output)
  throw new Error('Usage: node scripts/seed-sharing-spike.js OWNER REPO PR_NUMBER /absolute/private/output.json');
for (const name of ['SHARING_MIGRATION_DATABASE_URL', 'SHARING_ENCRYPTION_KEY', 'SHARING_GITHUB_USER_TOKEN'])
  if (!process.env[name]) throw new Error(`Missing ${name}`);
const github = githubClient(), token = process.env.SHARING_GITHUB_USER_TOKEN;
const user = await github.api('/user', token);
const access = await github.authorize(token, { owner, repo, number }, { write: true });
const snapshot = { ...await github.capture(token, access), id: randomUUID() };
const version = randomUUID(), bearer = randomToken(), browser = randomToken();
const expires = new Date(Date.now() + 15 * 60000).toISOString();
const file = snapshot.files[0].file;
const envelope = { schemaVersion: 1, snapshotId: snapshot.id, baseSha: snapshot.baseSha, headSha: snapshot.headSha,
  scope: 'full', runner: 'codex', model: 'runtime-spike-fixture', generatedAt: new Date().toISOString(),
  result: { anchor: { title: 'Runtime spike fixture', rule: 'Only authorized readers can load this fixture.',
    explanation: 'Synthetic fixture; no model was run and no excerpt is claimed to be verified.', file, excerpt: 'Synthetic excerpt' },
    slices: [{ title: 'Authorized read', navLabel: 'Read fixture', takeaway: 'Private storage is gated by GitHub.',
      explanation: 'Exercise the session and repository authorization boundary.', file, excerpt: 'Synthetic excerpt', next: '',
      risk: 'low', riskReason: 'Synthetic data.', importance: 'low', importanceReason: 'Runtime test only.',
      beats: [{ title: 'Read fixture', text: 'Exercise a protected read.', excerpt: 'Synthetic excerpt' }] }],
    omittedFiles: snapshot.files.slice(1).map(item => ({ file: item.file, reason: 'Not used by this synthetic fixture.' })) } };
const result = validatePublication(envelope, snapshot);
const cipher = await encrypt(token, process.env.SHARING_ENCRYPTION_KEY);
const db = database(process.env.SHARING_MIGRATION_DATABASE_URL);
try {
  // Write the credentials privately before committing, without overwriting a file.
  // On a DB error the file contains unusable random sessions and can be discarded.
  await writeFile(resolve(output), JSON.stringify({ versionId: version, bearerToken: bearer,
    browserCookie: { name: '__Host-walkthrough_session', value: browser, path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
    expiresAt: expires }, null, 2), { mode: 0o600, flag: 'wx' });
  await transaction(db, async client => {
    await client.query(`INSERT INTO walkthrough_private.github_connections(user_id,login,token_cipher,token_expires_at)
      VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET login=excluded.login,token_cipher=excluded.token_cipher,
      token_expires_at=excluded.token_expires_at,revoked_at=NULL`, [user.id, user.login, cipher, expires]);
    for (const [session, kind] of [[bearer, 'local'], [browser, 'browser']])
      await client.query('INSERT INTO walkthrough_private.app_sessions(token_hash,user_id,kind,expires_at) VALUES($1,$2,$3,$4)', [await hash(session), user.id, kind, expires]);
    const { rows } = await client.query(`INSERT INTO walkthrough_private.pr_snapshots(id,repo_id,number,installation_id,owner,repo,base_sha,head_sha,merge_base_sha,files,start_sha,end_sha)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$8) ON CONFLICT(repo_id,number,base_sha,head_sha,scope,start_sha,end_sha) DO NOTHING RETURNING id`,
      [snapshot.id, access.repoId, number, access.installationId, access.owner, access.repo, snapshot.baseSha, snapshot.headSha, snapshot.mergeBaseSha, JSON.stringify(snapshot.files)]);
    const snapshotId = rows[0]?.id || (await client.query('SELECT id FROM walkthrough_private.pr_snapshots WHERE repo_id=$1 AND number=$2 AND base_sha=$3 AND head_sha=$4',
      [access.repoId, number, snapshot.baseSha, snapshot.headSha])).rows[0].id;
    await client.query(`INSERT INTO walkthrough_private.walkthrough_versions(id,snapshot_id,schema_version,result,reported_runner,reported_model,origin,validation_level,publisher_id,publisher_login,generated_at,payload_digest)
      VALUES($1,$2,1,$3,'codex','runtime-spike-fixture','local','structure_and_snapshot',$4,$5,$6,$7)`,
      [version, snapshotId, JSON.stringify(result), user.id, user.login, envelope.generatedAt, await hash(canonicalJson(envelope))]);
  });
  console.log(`Seeded fixture ${version}. Private 15-minute session details saved to ${resolve(output)}.`);
} finally { await db.pool.end(); }

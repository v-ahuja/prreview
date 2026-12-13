import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { walkthrough, changedFiles } from '../demo/fixture.js';
import { publicationEnvelope, validatePublication, readJson, MAX_UPLOAD_BYTES, sourcePath, canonicalJson } from '../src/sharing/contracts.js';
import { randomToken, hash, encrypt } from '../src/sharing/crypto.js';
import { sharingHandler } from '../src/sharing/handler.js';
import { githubClient } from '../src/sharing/github.js';
import { SharingError } from '../src/sharing/errors.js';
import { runnerEnvironment } from '../src/local-runner.js';
import { renderWalkthrough } from '../src/view.js';
import { createSharingServer } from '../src/sharing-server.js';

const baseSha = 'a'.repeat(40), headSha = 'b'.repeat(40), mergeBaseSha = 'c'.repeat(40);
const snapshot = { id: randomUUID(), baseSha, headSha, mergeBaseSha,
  files: changedFiles.map(file => ({ file, base: file, head: file })) };
const saved = { baseSha, headSha, scope: 'full', runner: 'claude', model: 'sonnet', createdAt: '2026-10-31T12:00:00Z', result: walkthrough };

test('publication contract permits only bounded prose and rebuilds source evidence', () => {
  const envelope = publicationEnvelope({ ...saved, chat: 'private', token: 'secret' }, snapshot.id);
  assert.equal(validatePublication(envelope, snapshot).evidence.baseSha, mergeBaseSha);
  assert.doesNotMatch(JSON.stringify(envelope), /private|secret|location|sourceFiles/);
  const rejects = [
    input => { input.schemaVersion = 2; },
    input => { input.publisher = 'forged'; },
    input => { input.scope = 'range'; },
    input => { input.headSha = 'd'.repeat(40); },
    input => { input.result.evidence = { sourceFiles: { 'secrets.env': {} } }; },
    input => { input.result.anchor.file = '../secrets.env'; },
    input => { input.result.anchor.location = { line: 500 }; },
    input => { input.result.anchor.explanation = 'x'.repeat(16001); },
    input => { input.result.anchor.beats = [{ text: 'unexpected' }]; },
    input => { input.result.slices = Array(31).fill(input.result.slices[0]); },
    input => { input.result.slices[0].beats = Array(9).fill(input.result.slices[0].beats[0]); },
    input => { input.result.slices = [input.result.slices[0]]; },
    input => { input.result.omittedFiles = Array(201).fill({ file: changedFiles[0], reason: 'repeat' }); }
  ];
  for (const mutate of rejects) {
    const input = structuredClone(envelope); mutate(input);
    assert.throws(() => validatePublication(input, snapshot), SharingError);
  }
  for (const path of ['../x', '/x', 'a//b', 'a\\b', 'a/./b', 'a\0b']) assert.throws(() => sourcePath(path));
  assert.equal(sourcePath('src/a file #?.js'), 'src/a file #?.js');
  assert.equal(canonicalJson({ b: 2, a: [1, 3] }), canonicalJson({ a: [1, 3], b: 2 }));
});

test('malicious uploaded prose follows the existing safe rendering path', () => {
  const envelope = publicationEnvelope(saved, snapshot.id);
  envelope.result.anchor.title = '<img src=x onerror=alert(1)>';
  envelope.result.slices[0].explanation = '[click](javascript:alert(1))<script>alert(1)</script>';
  envelope.result.slices[0].beats[0].text = envelope.result.slices[0].explanation;
  const html = renderWalkthrough(validatePublication(envelope, snapshot));
  assert.doesNotMatch(html, /<img src=x|<script>alert|href="javascript:/);
  assert.match(html, /&lt;img/);
});

test('body size is enforced during streaming before JSON parsing', async () => {
  const request = body => new Request('https://api.example/v1/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.deepEqual(await readJson(request('{"ok":true}')), { ok: true });
  await assert.rejects(readJson(request('{')), { status: 400 });
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(MAX_UPLOAD_BYTES));
    controller.enqueue(new Uint8Array(1));
  }, cancel() { cancelled = true; } });
  await assert.rejects(readJson(new Request('https://api.example/v1/test', { method: 'POST', duplex: 'half',
    headers: { 'Content-Type': 'application/json' }, body: stream })), { status: 413 });
  assert.equal(cancelled, true);
});

async function fixture() {
  const key = randomBytes(32).toString('base64'), token = randomToken(), id = randomUUID();
  let reads = 0, allowed = true, calls = 0;
  const identity = { user_id: '42', login: 'reader', kind: 'local', expires_at: new Date(Date.now() + 60000),
    token_cipher: await encrypt('github-user-token', key) };
  const access = { repoId: '100', installationId: '200', owner: 'renamed', repo: 'repo', baseSha, headSha };
  const version = { id, result: { prose: 'private content' }, baseSha, headSha, mergeBaseSha,
    files: [{ file: 'new.js', base: 'old.js', head: 'new.js' }], provenance: { origin: 'local', validation: 'structure_and_snapshot' } };
  const repository = {
    session: async digest => digest === await hash(token) ? identity : null,
    metadata: async target => target === id ? { id, repoId: '100', number: 1, installationId: '200' } : null,
    version: async () => { reads++; return version; }
  };
  const github = { authorize: async (credential, target) => {
    calls++; assert.equal(credential, 'github-user-token'); assert.equal(target.repoId, '100');
    if (allowed instanceof Error) throw allowed;
    if (!allowed) throw new SharingError(404, 'Not found.');
    return access;
  }, code: async (credential, repo, sha, file) => ({ sha, file, content: 'source' }),
  api: async () => ({ id: 42, login: 'reader' }) };
  const options = { repository, github, encryptionKey: key, viewerOrigin: 'https://viewer.example' };
  const handle = sharingHandler(options);
  const request = (suffix = '', headers = {}) => handle(new Request(`https://api.example/v1/walkthroughs/${id}${suffix}`, {
    headers: { Authorization: `Bearer ${token}`, ...headers }
  }));
  return { request, handle, options, token, id, identity, access, version, reads: () => reads, calls: () => calls, deny: value => { allowed = value; } };
}

test('Node fallback exposes the same authenticated Fetch handler over HTTP', async () => {
  const f = await fixture(), server = createSharingServer(f.options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/walkthroughs/${f.id}`;
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${f.token}` } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).result, f.version.result);
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 405);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Edge function prefix is exact and rejects unprefixed or lookalike routes', async () => {
  const f = await fixture(), handler = sharingHandler({ ...f.options, pathPrefix: '/sharing' });
  const headers = { Authorization: `Bearer ${f.token}` };
  assert.equal((await handler(new Request(`https://api.example/sharing/v1/walkthroughs/${f.id}`, { headers }))).status, 200);
  assert.equal((await handler(new Request(`https://api.example/v1/walkthroughs/${f.id}`, { headers }))).status, 404);
  assert.equal((await handler(new Request(`https://api.example/sharing-evil/v1/walkthroughs/${f.id}`, { headers }))).status, 404);
});

test('read and pinned source require live user access before fetching private content', async () => {
  const f = await fixture();
  const first = await f.request();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal((await first.json()).repository.owner, 'renamed');
  const code = await f.request('/code?file=new.js&side=base');
  assert.deepEqual(await code.json(), { sha: mergeBaseSha, file: 'old.js', content: 'source' });
  assert.equal((await f.request('/code?file=secret.env&side=head')).status, 404);
  const before = f.reads();
  f.deny(false);
  assert.equal((await f.request()).status, 404);
  assert.equal((await f.request('/code?file=new.js&side=head')).status, 404);
  assert.equal(f.reads(), before);
  f.deny(new SharingError(503, 'GitHub is temporarily unavailable.'));
  assert.equal((await f.request()).status, 503);
  assert.equal(f.reads(), before);
  f.deny(true); f.access.repoId = '101';
  assert.equal((await f.request()).status, 404);
  f.access.repoId = '100'; f.access.installationId = '201';
  // A transfer can move a stable repository into a new app installation.
  // Live user/app coverage is authoritative, not the historical installation.
  assert.equal((await f.request()).status, 200);
  assert.equal(f.reads(), before + 1);
});

test('expired, revoked, absent and wrong-kind sessions fail closed; cookie and exact CORS work', async () => {
  const f = await fixture();
  const url = `https://api.example/v1/walkthroughs/${f.id}`;
  assert.equal((await f.handle(new Request(url))).status, 401);
  assert.equal((await f.request('', { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.request('', { Origin: 'null' })).status, 403);
  f.identity.expires_at = new Date(0);
  assert.equal((await f.request()).status, 401);
  f.identity.expires_at = new Date(Date.now() + 60000);
  f.identity.connection_revoked_at = new Date();
  assert.equal((await f.request()).status, 401);
  delete f.identity.connection_revoked_at;
  f.identity.kind = 'browser';
  assert.equal((await f.request()).status, 401);
  const response = await f.handle(new Request(url, { headers: {
    Origin: 'https://viewer.example', Cookie: `__Host-walkthrough_session=${f.token}`
  } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://viewer.example');
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  assert.equal((await f.handle(new Request(url, { method: 'POST' }))).status, 405);
});

test('GitHub adapter verifies PR, numeric identity and active user/app intersection', async () => {
  const calls = []; let permission = true, suspended = false, status = 200;
  const github = githubClient({ fetch: async (url, options) => {
    calls.push(url); assert.equal(options.headers.Authorization, 'Bearer user-token');
    if (status !== 200) return Response.json({ message: 'private upstream details' }, { status });
    const path = new URL(url).pathname;
    if (path === '/repositories/100') return Response.json({ id: 100, owner: { login: 'renamed' }, name: 'repo', permissions: { push: permission } });
    if (path.endsWith('/pulls/1')) return Response.json({ title: 'PR', base: { repo: { id: 100 }, sha: baseSha }, head: { sha: headSha } });
    if (path === '/user/installations') return Response.json({ installations: [{ id: 200, suspended_at: suspended ? 'today' : null }] });
    if (path === '/user/installations/200/repositories') return Response.json({ repositories: [{ id: 100 }] });
    throw new Error('Unexpected URL');
  } });
  const target = { repoId: '100', number: 1 };
  assert.equal((await github.authorize('user-token', target)).owner, 'renamed');
  permission = false;
  await assert.rejects(github.authorize('user-token', target, { write: true }), { status: 404 });
  assert.equal((await github.authorize('user-token', target)).repoId, '100');
  suspended = true;
  await assert.rejects(github.authorize('user-token', target), { status: 404 });
  status = 500;
  await assert.rejects(github.authorize('user-token', target), error => error.status === 503 && !error.message.includes('private'));
  status = 401;
  await assert.rejects(github.authorize('user-token', target), { status: 401 });
});

test('Edge dependency graph bundles without Node or local runner code; model env omits sharing secrets', async () => {
  const bundled = await build({ stdin: { contents: "import './src/sharing/handler.js'; import './src/sharing/repository.js'; import './src/sharing/github.js';",
    resolveDir: new URL('..', import.meta.url).pathname }, bundle: true, platform: 'browser', write: false, metafile: true });
  assert.ok(Object.keys(bundled.metafile.inputs).every(path => !/local-runner|generate|node_modules/.test(path)));
  const entry = await readFile(new URL('../../supabase/functions/sharing/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(entry, /node:|local-runner|generate\.js/);
  assert.deepEqual(runnerEnvironment({ PATH: '/bin', ANTHROPIC_API_KEY: 'model', SHARING_DATABASE_URL: 'private',
    SHARING_SESSION: 'secret', SUPABASE_SERVICE_ROLE_KEY: 'secret', WALKTHROUGH_SERVICE_TOKEN: 'secret' }), { PATH: '/bin', ANTHROPIC_API_KEY: 'model' });
});

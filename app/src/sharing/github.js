import { fail, notFound } from './errors.js';
import { isSha, sourcePath } from './contracts.js';

// A user token is required for all repository reads; installation tokens are never
// an authorization substitute. This adapter is Fetch-only and runs on Node or Deno.
export function githubClient({ fetch: request = globalThis.fetch } = {}) {
  async function api(path, token) {
    let response;
    try {
      response = await request(`https://api.github.com${path}`, { headers: {
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'pr-walkthrough-sharing', Authorization: `Bearer ${token}`
      }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    } catch { fail(503, 'GitHub is temporarily unavailable.'); }
    if (response.status === 401) fail(401, 'Sign in to sharing again.');
    if (response.status === 429 || response.status >= 500 || response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))
      fail(503, 'GitHub is temporarily unavailable.');
    if (!response.ok) notFound();
    try { return await response.json(); } catch { fail(503, 'GitHub returned an invalid response.'); }
  }
  async function pages(path, token, key) {
    const rows = [];
    for (let page = 1; page <= 50; page++) {
      const data = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, token);
      const batch = key ? data[key] : data;
      if (!Array.isArray(batch)) fail(503, 'GitHub returned an invalid list.');
      rows.push(...batch);
      if (batch.length < 100) return rows;
    }
    fail(503, 'GitHub repository list exceeds the supported limit.');
  }
  async function authorize(token, target, { write = false, admin = false } = {}) {
    const repo = target.repoId
      ? await api(`/repositories/${target.repoId}`, token)
      : await api(`/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`, token);
    if (!Number.isSafeInteger(repo.id) || target.repoId && String(repo.id) !== String(target.repoId)) notFound();
    const root = `/repos/${encodeURIComponent(repo.owner.login)}/${encodeURIComponent(repo.name)}`;
    const pull = await api(`${root}/pulls/${target.number}`, token);
    if (String(pull.base?.repo?.id) !== String(repo.id)) notFound();
    // Public repository reads alone do not prove the app currently covers it.
    const installations = await pages('/user/installations', token, 'installations');
    let installationId;
    for (const installation of installations) {
      if (installation.suspended_at) continue;
      const repositories = await pages(`/user/installations/${installation.id}/repositories`, token, 'repositories');
      if (repositories.some(item => String(item.id) === String(repo.id))) { installationId = installation.id; break; }
    }
    if (!installationId || write && !repo.permissions?.push && !repo.permissions?.admin || admin && !repo.permissions?.admin) notFound();
    return { repoId: String(repo.id), owner: repo.owner.login, repo: repo.name, number: target.number,
      installationId: String(installationId), private: repo.private, title: pull.title,
      baseSha: pull.base.sha, headSha: pull.head.sha, permissions: repo.permissions || {}, root };
  }
  async function capture(token, access) {
    const { root, number, baseSha, headSha } = access;
    if (!isSha(baseSha) || !isSha(headSha)) fail(503, 'GitHub returned invalid commits.');
    const compare = await api(`${root}/compare/${baseSha}...${headSha}?per_page=1`, token);
    const files = await pages(`${root}/pulls/${number}/files`, token);
    const latest = await api(`${root}/pulls/${number}`, token);
    if (latest.base.sha !== baseSha || latest.head.sha !== headSha) fail(409, 'The PR changed while capturing its snapshot. Try again.');
    if (!isSha(compare.merge_base_commit?.sha) || files.length !== latest.changed_files) fail(503, 'GitHub returned an incomplete snapshot.');
    if (!files.length || files.length > 200) fail(422, 'Sharing supports PRs with 1–200 changed files.');
    const manifest = files.map(file => ({ file: sourcePath(file.filename),
      base: file.status === 'added' ? null : sourcePath(file.previous_filename || file.filename),
      head: file.status === 'removed' ? null : sourcePath(file.filename) }));
    if (new Set(manifest.map(file => file.file)).size !== manifest.length) fail(503, 'GitHub returned duplicate files.');
    return { ...access, mergeBaseSha: compare.merge_base_commit.sha, files: manifest };
  }
  return { api, authorize, capture, async code(token, access, sha, file) {
    if (!isSha(sha)) fail(422, 'Invalid source commit.');
    const path = sourcePath(file).split('/').map(encodeURIComponent).join('/');
    const data = await api(`${access.root}/contents/${path}?ref=${sha}`, token);
    if (data.type !== 'file' || data.size > 1000000 || data.encoding !== 'base64' || typeof data.content !== 'string' || data.content.length > 1400000)
      fail(422, 'This file is binary or exceeds the 1 MB editor limit.');
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(data.content.replace(/\s/g, '')), c => c.charCodeAt(0))); }
    catch { fail(422, 'This file cannot be displayed as text.'); }
    if (content.includes('\0')) fail(422, 'This file cannot be displayed as text.');
    return { file, sha, content };
  } };
}

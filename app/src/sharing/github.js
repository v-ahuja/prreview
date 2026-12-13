import { fail, notFound } from './errors.js';
import { isSha, sourcePath } from './contracts.js';

// A user token is required for all repository reads; installation tokens are never
// an authorization substitute. This adapter is Fetch-only and runs on Node or Deno.
export function githubClient({ fetch: request = globalThis.fetch } = {}) {
  async function api(path, token, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await request(`https://api.github.com${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: {
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'pr-walkthrough-sharing', Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    } catch { fail(503, 'GitHub is temporarily unavailable.'); }
    if (response.status === 401) fail(401, 'Sign in to sharing again.');
    if (response.status === 429 || response.status >= 500 || response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))
      fail(503, 'GitHub is temporarily unavailable.');
    if (response.status === 422) fail(422, 'GitHub rejected this action. Refresh the PR and check the selected lines and permissions.');
    if (response.status === 409) fail(409, 'The PR changed. Refresh before trying again.');
    if (!response.ok) notFound();
    if (response.status === 204) return null;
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
      installationId: String(installationId), private: repo.private, title: pull.title, ownerId: String(repo.owner.id), ownerType:repo.owner.type,
      baseSha: pull.base.sha, headSha: pull.head.sha, permissions: repo.permissions || {}, root };
  }
  async function capture(token, access, selection = {}) {
    const { root, number, baseSha, headSha } = access;
    if (!isSha(baseSha) || !isSha(headSha)) fail(503, 'GitHub returned invalid commits.');
    const compare = await api(`${root}/compare/${baseSha}...${headSha}?per_page=1`, token);
    let files = await pages(`${root}/pulls/${number}/files`, token);
    const scope = selection.scope || 'full';
    let startSha = compare.merge_base_commit?.sha, endSha = headSha;
    if (!['full','since','range'].includes(scope)) fail(422,'Invalid walkthrough scope.');
    if (scope !== 'full') {
      startSha = selection.startSha; endSha = selection.endSha;
      if (!isSha(startSha) || !isSha(endSha) || startSha === endSha) fail(422,'Choose exact scope endpoints.');
      const commits = await pages(`${root}/pulls/${number}/commits`,token);
      const endIndex = commits.findIndex(c => c.sha === endSha);
      if (endIndex < 0 || scope === 'since' && endSha !== headSha) fail(409,'The scope endpoint is no longer in this PR.');
      const startIndex = commits.findIndex(c => c.sha === startSha);
      if (scope === 'range' && !commits.slice(0,endIndex+1).some(c => c.parents?.[0]?.sha === startSha) || startIndex >= endIndex) fail(422,'Choose a contiguous PR range.');
      // Git compare is a merge-base comparison. Require an ancestor start so it
      // represents the exact start/end diff, never silently replace an endpoint.
      const scoped = await api(`${root}/compare/${startSha}...${endSha}?per_page=100`,token);
      if (scoped.merge_base_commit?.sha !== startSha || !Array.isArray(scoped.files) || scoped.files.length >= 300) fail(409,'Exact comparison unavailable after a history change.');
      files = scoped.files;
    }
    const latest = await api(`${root}/pulls/${number}`, token);
    if (latest.base.sha !== baseSha || latest.head.sha !== headSha) fail(409, 'The PR changed while capturing its snapshot. Try again.');
    if (!isSha(compare.merge_base_commit?.sha) || scope === 'full' && files.length !== latest.changed_files) fail(503, 'GitHub returned an incomplete snapshot.');
    if (!files.length || files.length > 200) fail(422, 'Sharing supports PRs with 1–200 changed files.');
    const manifest = files.map(file => ({ file: sourcePath(file.filename),
      base: file.status === 'added' ? null : sourcePath(file.previous_filename || file.filename),
      head: file.status === 'removed' ? null : sourcePath(file.filename) }));
    if (new Set(manifest.map(file => file.file)).size !== manifest.length) fail(503, 'GitHub returned duplicate files.');
    return { ...access, scope,startSha,endSha,mergeBaseSha: compare.merge_base_commit.sha, files: manifest };
  }
  return { api, pages, authorize, capture,
    async oauth(body) {
      let response;
      try { response = await request('https://github.com/login/oauth/access_token',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)}); }
      catch { fail(503,'GitHub is temporarily unavailable.'); }
      if (response.status >= 500 || response.status === 429) fail(503,'GitHub is temporarily unavailable.');
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) fail(401,'GitHub sign-in expired.');
      return data;
    },
    async graphql(token,query,variables = {}) {
      const data = await api('/graphql',token,{method:'POST',body:{query,variables}});
      if (data.errors?.length) fail(422,'GitHub could not complete this review action. Refresh the PR and check permissions.');
      return data.data;
    },
    async repositories(token) {
      const installations = await pages('/user/installations',token,'installations');
      const result = [];
      for (const installation of installations.filter(i => !i.suspended_at)) {
        result.push(...await pages(`/user/installations/${installation.id}/repositories`,token,'repositories'));
      }
      return [...new Map(result.map(r => [r.id,r])).values()];
    },
    async code(token, access, sha, file) {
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

import { hash, decode64 } from './crypto.js';
import { isId, readJson, validatePublication, canonicalJson } from './contracts.js';
import { sharingAuth, sessionCookie } from './auth.js';
import { githubWebhook } from './lifecycle.js';
import { reviewService } from './reviews.js';
import { SharingError, fail, notFound } from './errors.js';

export function sharingHandler({ repository, github, encryptionKey, viewerOrigin, pathPrefix = '', now = Date.now, oauth, clientAddress, webhookSecret }) {
  const viewer = new URL(viewerOrigin), origin = viewer.origin;
  if (origin !== viewerOrigin || viewer.protocol !== 'https:' && !(viewer.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(viewer.hostname)))
    throw new Error('viewerOrigin must be an exact HTTPS origin (HTTP is allowed for explicit loopback development).');
  if (typeof encryptionKey !== 'string' || decode64(encryptionKey).length !== 32)
    throw new Error('SHARING_ENCRYPTION_KEY must contain 32 base64-encoded bytes.');
  const cookieName = sessionCookie;
  const auth = sharingAuth({repository,github,encryptionKey,oauth:oauth && {...oauth,viewerOrigin},now,clientAddress});
  const reviews = reviewService(github);
  async function session(request) {
    const authorization = request.headers.get('authorization');
    const cookie = request.headers.get('cookie')?.split(';').map(c => c.trim()).find(c => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    const bearer = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (authorization && !bearer) fail(401, 'Sign in to sharing.');
    const token = bearer || cookie;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'Sign in to sharing.');
    const identity = await repository.session(await hash(token));
    if (!identity || identity.revoked_at || identity.connection_revoked_at || identity.family_revoked_at || identity.family_expires_at && (!Number.isFinite(new Date(identity.family_expires_at).getTime()) || new Date(identity.family_expires_at).getTime() <= now()) || new Date(identity.expires_at).getTime() <= now() ||
      !Number.isFinite(new Date(identity.expires_at).getTime()) || bearer && identity.kind !== 'local' || !bearer && identity.kind !== 'browser') fail(401, 'Sign in to sharing again.');
    return { ...identity, sessionToken: token, token: await auth.providerToken(identity) };
  }
  return async request => {
    const headers = new Headers({ 'Cache-Control': 'no-store', 'Vary': 'Origin',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const json = (status, data) => Response.json(data, { status, headers });
    try {
      const requestOrigin = request.headers.get('origin');
      if (requestOrigin && requestOrigin !== origin && requestOrigin !== oauth?.apiOrigin) fail(403, 'Origin not allowed.');
      if (requestOrigin === origin) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
      }
      const url = new URL(request.url);
      if (pathPrefix && !url.pathname.startsWith(`${pathPrefix}/`)) notFound();
      const path = url.pathname.slice(pathPrefix.length);
      if (request.method === 'OPTIONS') {
        if (!['GET','POST','DELETE'].includes(request.headers.get('access-control-request-method'))) fail(405, 'Method not allowed.');
        const requested = (request.headers.get('access-control-request-headers') || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
        if (requested.some(value => !['authorization','content-type','x-csrf-token','idempotency-key'].includes(value))) fail(403, 'Header not allowed.');
        headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE');
        headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-CSRF-Token, Idempotency-Key');
        return new Response(null, { status: 204, headers });
      }
      if (path==='/webhooks/github' && request.method==='POST') return json(202,await githubWebhook(request,repository,webhookSecret));
      if (path.startsWith('/auth/')) return await auth.route(request,path,headers,session);
      const match = /^\/v1\/walkthroughs\/([^/]+)(\/code)?$/.exec(path);
      const pullMatch = /^\/v1\/pulls\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/([1-9]\d*)(?:\/(publish-context|walkthroughs|actions|code))?$/.exec(path);
      const known = ['/v1/me','/v1/repositories','/v1/pulls'].includes(path) || pullMatch || match && isId(match[1]);
      if (!known) notFound();
      if (request.method !== 'GET' && !(request.method === 'POST' && pullMatch && ['publish-context','walkthroughs','actions'].includes(pullMatch[4])) && !(request.method === 'DELETE' && match && !match[2])) fail(405,'Method not allowed.');
      if (pullMatch) {
        const operation=pullMatch[4];
        if (['actions','publish-context'].includes(operation) && request.method!=='POST' || [undefined,'code'].includes(operation) && request.method!=='GET') fail(405,'Method not allowed.');
      }
      const identity = await session(request);
      if (request.method !== 'GET') await auth.csrf(request,identity,request.headers.get('x-csrf-token'));
      if (path === '/v1/me') {
        const user = await github.api('/user', identity.token);
        if (String(user.id) !== String(identity.user_id)) fail(401, 'Sign in to sharing again.');
        return json(200, { id: String(user.id), login: user.login, viewerOrigin:origin, ...(identity.kind === 'browser' ? {csrfToken:await hash(`${identity.sessionToken}:csrf`)} : {}) });
      }
      if (path === '/v1/repositories') {
        return json(200,{repositories:(await github.repositories(identity.token)).map(r=>({id:String(r.id),owner:r.owner.login,name:r.name}))});
      }
      if (path === '/v1/pulls') {
        const repos=await github.repositories(identity.token);
        const selected=repos.find(r=>r.owner.login.toLowerCase()===url.searchParams.get('owner')?.toLowerCase() && r.name.toLowerCase()===url.searchParams.get('repo')?.toLowerCase());
        if (!selected) notFound();
        const pulls=await github.pages(`/repos/${encodeURIComponent(selected.owner.login)}/${encodeURIComponent(selected.name)}/pulls?state=open&sort=updated&direction=desc`,identity.token);
        return json(200,{pulls:pulls.map(p=>({repoId:String(selected.id),owner:selected.owner.login,repo:selected.name,number:p.number,title:p.title,baseSha:p.base.sha,headSha:p.head.sha}))});
      }
      if (pullMatch) {
        const [,owner,repo,number,operation]=pullMatch;
        if (!Number.isSafeInteger(Number(number))) notFound();
        const access=await github.authorize(identity.token,{owner,repo,number:Number(number)});
        await repository.observeAccess?.(access);
        if (!operation) return json(200,await reviews.workspace(identity.token,access));
        if (operation === 'code') {
          const side=url.searchParams.get('side'),file=url.searchParams.get('file');
          if (!['base','head'].includes(side)) fail(422,'Choose a source side.');
          const files=await github.pages(`${access.root}/pulls/${access.number}/files`,identity.token);
          const entry=files.find(f=>f.filename===file);if (!entry || side==='base' && entry.status==='added' || side==='head' && entry.status==='removed') notFound();
          const compare=side==='base'?await github.api(`${access.root}/compare/${access.baseSha}...${access.headSha}?per_page=1`,identity.token):null;
          const source=side==='base'?entry.previous_filename || entry.filename:entry.filename;
          return json(200,await github.code(identity.token,access,side==='base'?compare.merge_base_commit.sha:access.headSha,source));
        }
        if (operation === 'actions') {
          const input=await readJson(request,256*1024);
          input.actionKey=request.headers.get('idempotency-key');
          if (!isId(input.actionKey)) fail(422,'An Idempotency-Key UUID is required.');
          const result=await repository.reviewAction({identity,access,key:input.actionKey,input,work:()=>reviews.action(identity.token,identity,access,input)});
          return json(200,{result});
        }
        if (operation === 'publish-context') {
          const input=await readJson(request,4096);
          return json(201,await repository.register(await github.capture(identity.token,access,input)));
        }
        if (request.method === 'GET') {
          const before=url.searchParams.get('before'); if (before && !isId(before)) fail(422,'Invalid version cursor.');
          const versions=await repository.list(access.repoId,access.number,before);
          return json(200,{versions,nextCursor:versions.length===50?versions.at(-1).id:null});
        }
        const key=request.headers.get('idempotency-key');
        if (!isId(key)) fail(422,'An Idempotency-Key UUID is required.');
        const input=await readJson(request);
        if (!isId(input.snapshotId)) fail(422,'Register a snapshot first.');
        const snapshot=await repository.snapshot(input.snapshotId);
        if (!snapshot || snapshot.repoId!==access.repoId || snapshot.number!==access.number) notFound();
        // GitHub read permission permits publication in the individual release.
        // Future seat enforcement: await requireActiveSeat(identity,access.ownerId).
        const result=validatePublication(input,snapshot);
        const published=await repository.publish({identity,access,snapshot,input,result,key,digest:await hash(canonicalJson(input))});
        return json(published.reused?200:201,{...published,url:`${origin}/w/${published.id}`});
      }
      const metadata = await repository.metadata(match[1]);
      if (!metadata) notFound();
      const access = await github.authorize(identity.token, metadata);
      if (String(access.repoId) !== String(metadata.repoId)) notFound();
      if (request.method === 'DELETE') {
        await repository.withdraw(metadata.id,identity.user_id,(publisher,user)=>access.permissions.admin || String(publisher)===String(user) && access.permissions.push);
        return json(200,{withdrawn:true});
      }
      await repository.observeAccess?.(access);
      const version = await repository.version(metadata.id);
      if (!version) notFound();
      if (match[2]) {
        const file = url.searchParams.get('file'), side = url.searchParams.get('side');
        if (!['base', 'head'].includes(side)) fail(422, 'Choose base or head.');
        const source = version.files.find(item => item.file === file)?.[side];
        if (!source) notFound();
        return json(200, await github.code(identity.token, access, side === 'base' ? version.startSha || version.mergeBaseSha : version.endSha || version.headSha, source));
      }
      const { files, mergeBaseSha, ...result } = version;
      return json(200, { ...result, repository: { id: access.repoId, owner: access.owner, name: access.repo },
        number: metadata.number, archived: version.baseSha !== access.baseSha || version.headSha !== access.headSha });
    } catch (error) {
      // Never send upstream bodies, SQL diagnostics, tokens, or uploaded content.
      return json(error instanceof SharingError ? error.status : 503,
        { error: error instanceof SharingError ? error.message : 'Sharing is temporarily unavailable.' });
    }
  };
}

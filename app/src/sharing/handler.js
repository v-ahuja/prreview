import { hash, decrypt, decode64 } from './crypto.js';
import { isId } from './contracts.js';
import { SharingError, fail, notFound } from './errors.js';

export function sharingHandler({ repository, github, encryptionKey, viewerOrigin, pathPrefix = '', now = Date.now }) {
  const viewer = new URL(viewerOrigin), origin = viewer.origin;
  if (origin !== viewerOrigin || viewer.protocol !== 'https:' && !(viewer.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(viewer.hostname)))
    throw new Error('viewerOrigin must be an exact HTTPS origin (HTTP is allowed for explicit loopback development).');
  if (typeof encryptionKey !== 'string' || decode64(encryptionKey).length !== 32)
    throw new Error('SHARING_ENCRYPTION_KEY must contain 32 base64-encoded bytes.');
  const cookieName = '__Host-walkthrough_session';
  async function session(request) {
    const authorization = request.headers.get('authorization');
    const cookie = request.headers.get('cookie')?.split(';').map(c => c.trim()).find(c => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    const bearer = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (authorization && !bearer) fail(401, 'Sign in to sharing.');
    const token = bearer || cookie;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'Sign in to sharing.');
    const identity = await repository.session(await hash(token));
    if (!identity || identity.revoked_at || identity.connection_revoked_at || new Date(identity.expires_at).getTime() <= now() ||
      !Number.isFinite(new Date(identity.expires_at).getTime()) || bearer && identity.kind !== 'local' || !bearer && identity.kind !== 'browser' ||
      identity.token_expires_at && (!Number.isFinite(new Date(identity.token_expires_at).getTime()) || new Date(identity.token_expires_at).getTime() <= now())) fail(401, 'Sign in to sharing again.');
    return { ...identity, token: await decrypt(identity.token_cipher, encryptionKey) };
  }
  return async request => {
    const headers = new Headers({ 'Cache-Control': 'no-store', 'Vary': 'Origin',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const json = (status, data) => Response.json(data, { status, headers });
    try {
      const requestOrigin = request.headers.get('origin');
      if (requestOrigin && requestOrigin !== origin) fail(403, 'Origin not allowed.');
      if (requestOrigin === origin) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
      }
      const url = new URL(request.url);
      if (pathPrefix && !url.pathname.startsWith(`${pathPrefix}/`)) notFound();
      const path = url.pathname.slice(pathPrefix.length);
      if (request.method === 'OPTIONS') {
        if (request.headers.get('access-control-request-method') !== 'GET') fail(405, 'Method not allowed.');
        const requested = (request.headers.get('access-control-request-headers') || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
        if (requested.some(value => value !== 'authorization')) fail(403, 'Header not allowed.');
        headers.set('Access-Control-Allow-Methods', 'GET');
        headers.set('Access-Control-Allow-Headers', 'Authorization');
        return new Response(null, { status: 204, headers });
      }
      if (request.method !== 'GET') fail(405, 'Method not allowed.');
      const match = /^\/v1\/walkthroughs\/([^/]+)(\/code)?$/.exec(path);
      if (path !== '/v1/me' && (!match || !isId(match[1]))) notFound();
      const identity = await session(request);
      if (path === '/v1/me') {
        const user = await github.api('/user', identity.token);
        if (String(user.id) !== String(identity.user_id)) fail(401, 'Sign in to sharing again.');
        return json(200, { id: String(user.id), login: user.login });
      }
      const metadata = await repository.metadata(match[1]);
      if (!metadata) notFound();
      const access = await github.authorize(identity.token, metadata);
      if (String(access.repoId) !== String(metadata.repoId) || String(access.installationId) !== String(metadata.installationId)) notFound();
      const version = await repository.version(metadata.id);
      if (!version) notFound();
      if (match[2]) {
        const file = url.searchParams.get('file'), side = url.searchParams.get('side');
        if (!['base', 'head'].includes(side)) fail(422, 'Choose base or head.');
        const source = version.files.find(item => item.file === file)?.[side];
        if (!source) notFound();
        return json(200, await github.code(identity.token, access, side === 'base' ? version.mergeBaseSha : version.headSha, source));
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

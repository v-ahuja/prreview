import { hash, randomToken, encrypt, decrypt } from './crypto.js';
import { readJson } from './contracts.js';
import { fail } from './errors.js';

export const sessionCookie = '__Host-walkthrough_session';
const stateCookie = '__Host-walkthrough_oauth';
const cookie = (name, value, age) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
export const cookieValue = (request, name) => request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`))?.slice(name.length + 1);
const htmlEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function sharingAuth({ repository, github, encryptionKey, oauth, now = Date.now, clientAddress = () => 'unknown' }) {
  const apiOrigin = oauth?.apiOrigin;
  if (oauth) {
    const url = new URL(apiOrigin);
    if (url.origin !== apiOrigin || url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Invalid sharing API origin.');
  }
  const callback = () => `${apiOrigin}${oauth.pathPrefix || ''}/auth/callback`;
  const verify = () => `${apiOrigin}${oauth.pathPrefix || ''}/auth/device/verify`;
  async function rate(request, label, limit = 20) {
    await repository.rate(`${label}:${await hash(clientAddress(request))}`, limit, 600);
  }
  async function tokens(data) {
    if (!data?.access_token || typeof data.access_token !== 'string') fail(401,'GitHub sign-in expired.');
    return { token_cipher: await encrypt(data.access_token,encryptionKey),
      refresh_cipher: data.refresh_token ? await encrypt(data.refresh_token,encryptionKey) : null,
      token_expires_at: data.expires_in ? new Date(now() + data.expires_in*1000) : null,
      refresh_expires_at: data.refresh_token_expires_in ? new Date(now() + data.refresh_token_expires_in*1000) : null };
  }
  async function providerToken(identity) {
    if (!identity.token_expires_at || new Date(identity.token_expires_at).getTime() > now()+60000) return decrypt(identity.token_cipher,encryptionKey);
    if (!oauth) fail(401,'Sign in to sharing again.');
    // The row lock spans the remote exchange, so rotating provider tokens cannot race.
    const result = await repository.connection(identity.user_id,async (row,save) => {
      if (!row || row.revoked_at) return null;
      if (!row.token_expires_at || new Date(row.token_expires_at).getTime() > now()+60000) return decrypt(row.token_cipher,encryptionKey);
      if (!row.refresh_cipher || new Date(row.refresh_expires_at).getTime() <= now()) return null;
      try {
        const data = await github.oauth({ client_id: oauth.clientId,client_secret: oauth.clientSecret,grant_type:'refresh_token',refresh_token:await decrypt(row.refresh_cipher,encryptionKey) });
        const next = await tokens(data); await save(next); return data.access_token;
      } catch (error) {
        if (error.status === 503) throw error;
        await save({ ...row,revoked_at:new Date(now()) }); return null;
      }
    });
    if (!result) fail(401,'Sign in to sharing again.');
    return result;
  }
  async function csrf(request, identity, submitted) {
    if (identity.kind !== 'browser') return;
    const origin = request.headers.get('origin');
    if (!origin || ![apiOrigin,oauth?.viewerOrigin].includes(origin) || submitted !== await hash(`${identity.sessionToken}:csrf`)) fail(403,'Refresh the page and try again.');
  }
  async function route(request,path,headers,session) {
    const url = new URL(request.url);
    const json = (status,value) => Response.json(value,{status,headers});
    const redirect = to => { headers.set('Location',to); return new Response(null,{status:303,headers}); };
    const html = body => {
      headers.set('Content-Type','text/html; charset=utf-8');
      headers.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect PR Review</title><style>body{font:18px system-ui;max-width:36rem;margin:12vh auto;padding:24px;line-height:1.6}input,button{font:inherit;padding:10px}code{font-size:24px}</style>${body}</html>`,{headers});
    };
    if (path === '/auth/refresh' && request.method === 'POST') {
      await rate(request,'refresh',100);
      const body = await readJson(request,4096);
      if (!validToken(body.refreshToken)) fail(401,'Sign in again.');
      return json(200,await repository.refresh(await hash(body.refreshToken)));
    }
    if (path === '/auth/logout' && request.method === 'POST') {
      const identity = await session(request);
      await csrf(request,identity,request.headers.get('x-csrf-token'));
      await repository.logout(await hash(identity.sessionToken),identity.family_id);
      headers.append('Set-Cookie',cookie(sessionCookie,'',0)); return json(200,{signedOut:true});
    }
    if (!oauth) fail(503,'Browser sign-in has not been configured.');
    if (path === '/auth/device' && request.method === 'POST') {
      await rate(request,'pair-start');
      await repository.rate('pair-start:global',1000,600);
      const body = await readJson(request,4096);
      if (!validToken(body.challenge)) fail(422,'Invalid pairing challenge.');
      const deviceCode = randomToken();
      // Ten hex characters avoid ambiguous glyphs while providing 40 bits of entropy.
      const code = Array.from(crypto.getRandomValues(new Uint8Array(5)),x => x.toString(16).padStart(2,'0')).join('').toUpperCase();
      await repository.pairStart(await hash(deviceCode),await hash(code),body.challenge);
      return json(201,{deviceCode,userCode:code,verificationUrl:verify(),expiresIn:600,interval:5});
    }
    if (path === '/auth/device/token' && request.method === 'POST') {
      await rate(request,'pair-poll',150);
      const body = await readJson(request,4096);
      if (!validToken(body.deviceCode) || !validToken(body.verifier)) fail(401,'Invalid pairing proof.');
      return json(200,await repository.pairPoll(await hash(body.deviceCode),await hash(body.verifier)));
    }
    if (path === '/auth/login' && request.method === 'GET') {
      await rate(request,'oauth');
      const state = randomToken(), verifier = randomToken();
      const returnPath=url.searchParams.get('return');
      await repository.oauthStart(await hash(state),await encrypt(verifier,encryptionKey),/^\/w\/[a-f0-9-]{36}$/.test(returnPath || '') ? returnPath : null);
      headers.append('Set-Cookie',cookie(stateCookie,state,600));
      const target = new URL('https://github.com/login/oauth/authorize');
      target.search = new URLSearchParams({client_id:oauth.clientId,redirect_uri:callback(),state,code_challenge:await hash(verifier),code_challenge_method:'S256'});
      return redirect(target.href);
    }
    if (path === '/auth/callback' && request.method === 'GET') {
      const state = url.searchParams.get('state');
      if (!validToken(state) || cookieValue(request,stateCookie) !== state) fail(401,'Sign-in state expired. Start again.');
      const saved = await repository.oauthConsume(await hash(state));
      if (!saved || !url.searchParams.get('code')) fail(401,'Sign-in state expired. Start again.');
      const data = await github.oauth({client_id:oauth.clientId,client_secret:oauth.clientSecret,code:url.searchParams.get('code'),redirect_uri:callback(),code_verifier:await decrypt(saved.verifier_cipher,encryptionKey)});
      const user = await github.api('/user',data.access_token);
      if (!Number.isSafeInteger(user.id) || !user.login) fail(401,'GitHub identity unavailable.');
      await repository.saveConnection({ ...await tokens(data),id:user.id,login:user.login });
      const token = randomToken(); await repository.browserSession(await hash(token),user.id);
      headers.append('Set-Cookie',cookie(sessionCookie,token,43200)); headers.append('Set-Cookie',cookie(stateCookie,'',0));
      return redirect(saved.return_path ? oauth.viewerOrigin + saved.return_path : verify());
    }
    if (path === '/auth/device/verify' && request.method === 'GET') {
      if (!cookieValue(request,sessionCookie)) return html(`<h1>Connect PR Review</h1><p>Sign in, then enter the code shown in your Mac app.</p><a href="${htmlEscape(oauth.pathPrefix || '')}/auth/login">Sign in with GitHub</a>`);
      const identity = await session(request);
      const csrfToken = await hash(`${identity.sessionToken}:csrf`);
      return html(`<h1>Connect your Mac</h1><p>Signed in as <strong>@${htmlEscape(identity.login)}</strong>. Only enter a code you just requested in PR Review.</p><form method="post" action="${htmlEscape(oauth.pathPrefix || '')}/auth/device/approve"><input type="hidden" name="csrf" value="${csrfToken}"><label>Code <input name="code" required pattern="[A-Fa-f0-9]{10}" maxlength="10" autocomplete="off"></label><button>Approve connection</button></form><p>You can close this window after approval.</p>`);
    }
    if (path === '/auth/device/approve' && request.method === 'POST') {
      await rate(request,'pair-approve');
      const identity = await session(request);
      if (identity.kind !== 'browser') fail(403,'Use a signed-in browser to approve.');
      const reader=request.body?.getReader();if(!reader)fail(400,'Expected approval form.');
      let raw='',size=0;const decoder=new TextDecoder();
      try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();fail(413,'Request is too large.');}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
      const form = new URLSearchParams(raw);
      await csrf(request,identity,form.get('csrf'));
      const code = form.get('code')?.toUpperCase();
      if (!/^[A-F0-9]{10}$/.test(code || '')) fail(422,'Enter the code shown on your Mac.');
      await repository.pairApprove(await hash(code),identity.user_id);
      return html('<h1>Mac connected</h1><p>Return to PR Review. You can close this window.</p>');
    }
    fail(404,'Not found.');
  }
  return { route,providerToken,csrf };
}

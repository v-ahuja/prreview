import { fail } from './errors.js';
import { isId, readBytes } from './contracts.js';

export async function githubWebhook(request,repository,secret) {
  if (!secret) fail(503,'Webhook receiver is not configured.');
  const signature=request.headers.get('x-hub-signature-256'),delivery=request.headers.get('x-github-delivery');
  if (!/^sha256=[a-f0-9]{64}$/.test(signature || '') || !isId(delivery)) fail(401,'Invalid webhook signature.');
  const body=await readBytes(request);
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const expected=Uint8Array.from(signature.slice(7).match(/../g),value=>parseInt(value,16));
  if(!await crypto.subtle.verify('HMAC',key,expected,body))fail(401,'Invalid webhook signature.');
  let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{fail(400,'Invalid webhook body.');}
  if(!payload || typeof payload!=='object' || Array.isArray(payload))fail(422,'Invalid webhook payload.');
  const event=request.headers.get('x-github-event');
  if(event==='github_app_authorization'&&payload.action==='revoked') {
    if(!Number.isSafeInteger(payload.sender?.id))fail(422,'Invalid GitHub identity.');
    await repository.revokeConnection(payload.sender.id,delivery);
  } else if(['installation','installation_repositories','repository'].includes(event)) {
    // Removal/transfer notifications request reconciliation against authoritative
    // app inventory, so an old installation event cannot delete a transferred repo.
    await repository.queueReconciliation(delivery);
  }
  return {accepted:true};
}

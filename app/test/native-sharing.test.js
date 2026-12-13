import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {database} from '../src/db.js';
import {sharingRepository} from '../src/sharing/repository.js';
import {sharingHandler} from '../src/sharing/handler.js';
import {hash,encrypt,randomToken} from '../src/sharing/crypto.js';
import {publicationEnvelope} from '../src/sharing/contracts.js';
import {walkthrough,changedFiles} from '../demo/fixture.js';

const baseSha='a'.repeat(40),headSha='b'.repeat(40),startSha='c'.repeat(40);
test('native auth, publication, billing history and retry contracts in PostgreSQL',{skip:!process.env.SHARING_TEST_DATABASE_URL},async t=>{
  const admin=database(process.env.SHARING_TEST_DATABASE_URL),name=`native_${randomUUID().replaceAll('-','')}`;
  let db;
  try {
    for(const role of ['anon','authenticated'])await admin.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role} NOLOGIN; END IF; END $$`);
    await admin.query(`CREATE DATABASE ${name}`);
    const url=new URL(process.env.SHARING_TEST_DATABASE_URL);url.pathname='/'+name;db=database(url.href);
    for(const file of ['20261031000000_private_sharing.sql','20261213000000_native_review.sql'])await db.query(await readFile(new URL(`../../supabase/migrations/${file}`,import.meta.url),'utf8'));
    const runtime={transaction:work=>db.transaction(async tx=>{await tx.query('SET LOCAL ROLE walkthrough_backend');return work(tx);})};
    runtime.query=(sql,args)=>runtime.transaction(tx=>tx.query(sql,args));
    const repository=sharingRepository(runtime),key=randomBytes(32).toString('base64');
    await repository.saveConnection({id:42,login:'reader',token_cipher:await encrypt('github-token',key),refresh_cipher:null,token_expires_at:null,refresh_expires_at:null});
    const token=randomToken();await db.query("INSERT INTO walkthrough_private.app_sessions(token_hash,user_id,kind,expires_at) VALUES($1,42,'local',now()+interval '1 hour')",[await hash(token)]);
    const access={repoId:'100',number:1,owner:'team',repo:'repo',ownerId:'500',ownerType:'Organization',installationId:'200',baseSha,headSha,permissions:{},root:'/repos/team/repo'};
    let allowed=true;
    const github={api:async(path,credential)=>{assert.equal(credential,'github-token');return {id:42,login:'reader'};},authorize:async(credential)=>{assert.equal(credential,'github-token');if(!allowed)throw Object.assign(new Error('Denied'),{status:404});return access;},capture:async()=>({...access,scope:'full',startSha,mergeBaseSha:startSha,endSha:headSha,files:changedFiles.map(file=>({file,base:file,head:file}))}),code:async(_token,_access,sha,file)=>({sha,file,content:'pinned'})};
    const handler=sharingHandler({repository,github,encryptionKey:key,viewerOrigin:'https://viewer.example',oauth:{apiOrigin:'https://api.example',clientId:'client',clientSecret:'secret'},webhookSecret:'hook-secret',clientAddress:()=> 'test-client'});
    const request=async(path,{body,headers={},method=body?'POST':'GET',authenticated=true}={})=>handler(new Request('https://api.example'+path,{method,headers:{...(authenticated?{Authorization:`Bearer ${token}`} : {}),...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined}));
    await t.test('pairing requires approval, verifier, expiry and single use; refresh replay revokes the family',async()=>{
      const verifier=randomToken();
      const started=await request('/auth/device',{body:{challenge:await hash(verifier)},authenticated:false});assert.equal(started.status,201);
      const pair=await started.json();assert.equal(pair.verificationUrl,'https://api.example/auth/device/verify');assert.match(pair.userCode,/^[A-F0-9]{10}$/);
      const poll=()=>request('/auth/device/token',{body:{deviceCode:pair.deviceCode,verifier},authenticated:false});
      assert.equal((await poll()).status,428);
      await repository.pairApprove(await hash(pair.userCode),42);
      assert.equal((await request('/auth/device/token',{body:{deviceCode:pair.deviceCode,verifier:randomToken()},authenticated:false})).status,401);
      await db.query("UPDATE walkthrough_private.device_pairings SET next_poll_at=now()-interval '1 second'");
      const completed=await poll();assert.equal(completed.status,200);const credentials=await completed.json();
      assert.equal((await poll()).status,401);
      assert.equal((await repository.session(await hash(credentials.accessToken))).kind,'local');
      const concurrent=await Promise.allSettled([repository.refresh(await hash(credentials.refreshToken)),repository.refresh(await hash(credentials.refreshToken))]);
      assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);assert.equal(concurrent.filter(r=>r.status==='rejected'&&r.reason.status===401).length,1);
      const refreshed=concurrent.find(r=>r.status==='fulfilled').value;
      assert.ok((await repository.session(await hash(refreshed.accessToken))).family_revoked_at);
      const denied=await handler(new Request('https://api.example/v1/me',{headers:{Authorization:`Bearer ${refreshed.accessToken}`}}));assert.equal(denied.status,401);
      const state=randomToken();await repository.oauthStart(await hash(state),await encrypt('verifier',key),'/w/'+randomUUID());
      assert.ok(await repository.oauthConsume(await hash(state)));assert.equal(await repository.oauthConsume(await hash(state)),null);
    });
    let snapshot,envelope,publishedId;
    await t.test('read-only user publishes once under concurrent retries; content and endpoints are immutable',async()=>{
      const context=await request('/v1/pulls/team/repo/1/publish-context',{body:{scope:'full'}});assert.equal(context.status,201);snapshot=await context.json();
      envelope=publicationEnvelope({baseSha,headSha,scope:'full',runner:'codex',model:'',createdAt:new Date().toISOString(),result:walkthrough},snapshot.id);
      const actionKey=randomUUID(),publish=body=>request('/v1/pulls/team/repo/1/walkthroughs',{body,headers:{'Idempotency-Key':actionKey}});
      const results=await Promise.all([publish(envelope),publish(envelope)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);
      const ids=await Promise.all(results.map(r=>r.json()));assert.equal(ids[0].id,ids[1].id);publishedId=ids[0].id;
      assert.equal((await db.query('SELECT count(*)::int n FROM walkthrough_private.usage_events')).rows[0].n,1);
      const altered=structuredClone(envelope);altered.result.anchor.title+=' edit';assert.equal((await publish(altered)).status,409);
      const version=await request('/v1/walkthroughs/'+publishedId);assert.equal(version.status,200);assert.equal((await version.json()).provenance.publisher,'reader');
      const listing=await request('/v1/pulls/team/repo/1/walkthroughs');assert.equal((await listing.json()).versions.length,1);
      const code=await request(`/v1/walkthroughs/${publishedId}/code?file=${encodeURIComponent(changedFiles[0])}&side=base`);assert.equal((await code.json()).sha,startSha);
      assert.equal((await request(`/v1/walkthroughs/${publishedId}/code?file=secrets.env&side=base`)).status,404);
      assert.equal((await request('/v1/walkthroughs/'+publishedId,{method:'DELETE'})).status,404);
      access.permissions.push=true;assert.equal((await request('/v1/walkthroughs/'+publishedId,{method:'DELETE'})).status,200);access.permissions.push=false;
      assert.equal((await request('/v1/walkthroughs/'+publishedId)).status,404);
    });
    await t.test('scope identities and billing attribution survive transfers; seat intervals cannot overlap',async()=>{
      const accountA=randomUUID(),accountB=randomUUID();
      for(const account of [accountA,accountB])await db.query('INSERT INTO walkthrough_private.billing_accounts(id,name) VALUES($1,$2)',[account,account]);
      await db.query('INSERT INTO walkthrough_private.billing_owner_mappings(id,owner_id,account_id,verified_by) VALUES($1,500,$2,42)',[randomUUID(),accountA]);
      await repository.usage(42,access,'review','before-transfer');
      await db.query('UPDATE walkthrough_private.billing_owner_mappings SET ends_at=now() WHERE owner_id=500');
      await db.query('INSERT INTO walkthrough_private.billing_owner_mappings(id,owner_id,account_id,verified_by) VALUES($1,500,$2,42)',[randomUUID(),accountB]);
      await repository.usage(42,access,'review','after-transfer');
      const rows=(await db.query("SELECT action_key,account_id FROM walkthrough_private.usage_events WHERE action_key LIKE '%transfer' ORDER BY action_key")).rows;
      assert.equal(rows.find(r=>r.action_key==='before-transfer').account_id,accountA);assert.equal(rows.find(r=>r.action_key==='after-transfer').account_id,accountB);
      await db.query("INSERT INTO walkthrough_private.billing_memberships VALUES($1,42,'member')",[accountB]);
      await db.query('INSERT INTO walkthrough_private.seat_history(id,account_id,user_id) VALUES($1,$2,42)',[randomUUID(),accountB]);
      await assert.rejects(db.query('INSERT INTO walkthrough_private.seat_history(id,account_id,user_id,starts_at,ends_at) VALUES($1,$2,42,now(),now()+interval \'1 day\')',[randomUUID(),accountB]),{code:'23P01'});
      const full=await repository.snapshot(snapshot.id);
      const range=await repository.register({...access,...full,id:undefined,scope:'range',startSha,endSha:'d'.repeat(40)});assert.notEqual(range.id,full.id);
      const duplicate=await repository.register({...access,...full,id:undefined});assert.equal(duplicate.id,full.id);
    });
    await t.test('review action transactions deduplicate simultaneous calls and reject payload reuse',async()=>{
      let calls=0;const actionKey=randomUUID(),input={action:'comment',body:'review'};
      const action=payload=>repository.reviewAction({identity:{user_id:42},access,key:actionKey,input:payload,work:async()=>{calls++;return {id:123};}});
      const result=await Promise.all([action(input),action(input)]);assert.deepEqual(result,[{id:123},{id:123}]);assert.equal(calls,1);
      await assert.rejects(action({...input,body:'changed'}),{status:409});
    });
    await t.test('browser mutations need CSRF; direct client roles cannot access any new private table',async()=>{
      const browser=randomToken();await repository.browserSession(await hash(browser),42);
      const headers={Origin:'https://viewer.example',Cookie:`__Host-walkthrough_session=${browser}`,'Content-Type':'application/json'};
      const route='https://api.example/v1/pulls/team/repo/1/publish-context';
      assert.equal((await handler(new Request(route,{method:'POST',headers,body:'{}'}))).status,403);
      headers['X-CSRF-Token']=await hash(`${browser}:csrf`);
      assert.equal((await handler(new Request(route,{method:'POST',headers,body:'{}'}))).status,201);
      for(const role of ['anon','authenticated']) {
        const tables=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='walkthrough_private'")).rows;
        for(const row of tables)assert.equal((await db.query('SELECT has_table_privilege($1,$2,\'SELECT\') allowed',[role,'walkthrough_private.'+row.tablename])).rows[0].allowed,false);
      }
      let mutations=0;
      github.authorize=async()=>{mutations++;throw new Error('GitHub unavailable');};
      const unavailable=await request('/v1/pulls/team/repo/1/walkthroughs');assert.equal(unavailable.status,503);assert.equal(mutations,1);
    });
    await t.test('signed lifecycle deliveries revoke once; complete inventory removes absent artifacts without deleting transferred/recent data',async()=>{
      const payload=JSON.stringify({action:'revoked',sender:{id:42}}),delivery=randomUUID();
      const webhook=(signature)=>handler(new Request('https://api.example/webhooks/github',{method:'POST',headers:{'Content-Type':'application/json','X-GitHub-Event':'github_app_authorization','X-GitHub-Delivery':delivery,'X-Hub-Signature-256':signature},body:payload}));
      assert.equal((await webhook('sha256='+'0'.repeat(64))).status,401);
      const signature='sha256='+createHmac('sha256','hook-secret').update(payload).digest('hex');
      assert.equal((await webhook(signature)).status,202);
      assert.ok((await repository.session(await hash(token))).revoked_at);
      await repository.saveConnection({id:42,login:'reader',token_cipher:await encrypt('new-provider',key),refresh_cipher:null,token_expires_at:null,refresh_expires_at:null});
      assert.equal((await webhook(signature)).status,202);
      assert.equal((await db.query('SELECT revoked_at FROM walkthrough_private.github_connections WHERE user_id=42')).rows[0].revoked_at,null);
      assert.ok((await repository.session(await hash(token))).revoked_at);
      const orphan=await repository.register({...access,repoId:'101',installationId:'201',scope:'full',startSha,mergeBaseSha:startSha,endSha:headSha,files:[{file:'a',base:'a',head:'a'}]});
      await db.query("UPDATE walkthrough_private.pr_snapshots SET created_at=now()-interval '1 day' WHERE repo_id=101");
      const cutoff=new Date();
      const suspended=await repository.reconcile({repoIds:[],suspendedInstallations:['201'],startedAt:cutoff});assert.equal(suspended.removed,0);
      const removed=await repository.reconcile({repoIds:['100'],suspendedInstallations:[],startedAt:cutoff});assert.equal(removed.removed,1);assert.equal(await repository.snapshot(orphan.id),null);
      // A repository observed through a new installation after inventory capture
      // must survive the old inventory even if the inventory did not include it.
      await repository.observeAccess({...access,installationId:'999'});
      const retained=await repository.reconcile({repoIds:[],suspendedInstallations:[],startedAt:cutoff});assert.equal(retained.removed,0);assert.ok(await repository.snapshot(snapshot.id));
    });

  } finally {if(db)await db.pool.end();await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);await admin.pool.end();}
});

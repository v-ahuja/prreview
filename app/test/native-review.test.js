import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {reviewService} from '../src/sharing/reviews.js';
import {applySuggestions} from '../src/sharing/suggestions.js';
import {nativeBridge} from '../bin/pr-native-bridge.js';
import {createMarkdown} from '../src/markdown.js';
import {githubClient} from '../src/sharing/github.js';

const head='b'.repeat(40),base='a'.repeat(40),identity={user_id:'42'};
const access={repoId:'100',installationId:'200',number:1,owner:'team',repo:'repo',root:'/repos/team/repo',baseSha:base,headSha:head,permissions:{}};
test('review actions bind full/ranged/file comments to the displayed revision and signed-in user',async()=>{
  const calls=[];
  let comments=[];
  const github={pages:async path=>path.endsWith('/files')?[{filename:'new.js'}]:comments,api:async(path,token,options)=>{calls.push({path,token,...options});return {id:1};}};
  const service=reviewService(github),action=(input)=>service.action('user-token',identity,access,{expectedHead:head,actionKey:randomUUID(),...input});
  await action({action:'review',event:'COMMENT',body:'review',comments:[{path:'new.js',side:'RIGHT',line:8,startLine:5,startSide:'RIGHT',body:'range'}]});
  assert.equal(calls[0].token,'user-token');assert.equal(calls[0].body.commit_id,head);assert.equal(calls[0].body.comments[0].start_line,5);assert.match(calls[0].body.body,/pr-review-action/);
  await action({action:'line-comment',body:'file',path:'new.js',subjectType:'file'});assert.equal(calls.at(-1).body.subject_type,'file');
  const before=calls.length;
  await assert.rejects(action({action:'review',event:'COMMENT',body:'',comments:[]}),{status:422});
  await assert.rejects(action({action:'comment',body:'',expectedHead:head}),{status:422});
  await assert.rejects(action({action:'comment',body:'draft',expectedHead:base}),{status:409});
  await assert.rejects(action({action:'line-comment',body:'bad path',path:'secrets.env',line:1,side:'RIGHT'}),{status:422});
  await assert.rejects(action({action:'edit-comment',kind:'issue',commentId:4,body:'edit'}),{status:404});assert.equal(calls.length,before);
  const key=randomUUID();comments=[{id:8,user:{id:42},body:`saved\n\n<!-- pr-review-action:${key} -->`}];
  assert.equal((await action({action:'comment',body:'saved',actionKey:key})).id,8);assert.equal(calls.length,before);
  comments=[{id:8,user:{id:99},body:'other user'}];await assert.rejects(action({action:'delete-comment',kind:'issue',commentId:8}),{status:404});
});

test('suggestion batch uses authoritative code, one non-forced commit, and suggested author attribution',async()=>{
  const calls=[],id=4,thread={id:'thread',isOutdated:false,isResolved:false,viewerCanResolve:true,comments:{nodes:[{databaseId:id}]}},comment={id,path:'src/a.js',side:'RIGHT',line:2,start_line:2,commit_id:head,body:'```suggestion\nnew line\n```',user:{id:77,login:'author'}};
  const github={pages:async()=>[comment],code:async()=>({content:'first\nold line\nlast\n'}),graphql:async()=>({}),api:async(path,token,options)=>{
    calls.push({path,token,...options});
    if(path.endsWith('/pulls/1'))return {head:{sha:head,ref:'topic',repo:{id:101}}};
    if(path==='/repositories/101')return {owner:{login:'fork'},name:'repo',permissions:{push:true}};
    if(path.endsWith('/contents/src/a.js?ref='+head))return {sha:'blob'};
    if(path.endsWith('/git/commits/'+head))return {tree:{sha:'tree'}};
    if(path.endsWith('/git/trees/tree?recursive=1'))return {tree:[{path:'src/a.js',mode:'100755',sha:'blob'}]};
    if(path.endsWith('/git/trees')){assert.equal(options.body.tree[0].content,'first\nnew line\nlast\n');assert.equal(options.body.tree[0].mode,'100755');return {sha:'new-tree'};}
    if(path.endsWith('/git/commits')){assert.deepEqual(options.body.parents,[head]);assert.match(options.body.message,/Co-authored-by: author <77\+author@users.noreply.github.com>/);return {sha:'commit'};}
    if(path.endsWith('/git/refs/heads/topic')){assert.equal(options.body.force,false);return {};}
    throw new Error('Unexpected request '+path);
  }};
  const input={actionKey:randomUUID(),expectedHead:head,commentIds:[id]};
  const result=await applySuggestions(github,{threads:async()=>({threads:[thread]})},'user-token',identity,access,input);assert.equal(result.sha,'commit');
  assert.equal(calls.filter(c=>c.path.endsWith('/git/commits')).length,1);assert.ok(calls.every(c=>c.token==='user-token'));
  const before=calls.filter(c=>c.method==='POST'||c.method==='PATCH').length;thread.isOutdated=true;
  await assert.rejects(applySuggestions(github,{threads:async()=>({threads:[thread]})},'user-token',identity,access,input),{status:409});
  assert.equal(calls.filter(c=>c.method==='POST'||c.method==='PATCH').length,before);
});

test('native local generation uses exact scope endpoints and AI only sees submitted messages',async()=>{
  let generated;
  const response=await nativeBridge({action:'generate',pr:'https://github.com/team/repo/pull/1',expectedHead:head,expectedBase:base,runner:'codex',scope:'range',from:head,to:head},{
    token:async()=>'local-gh-token',pull:async()=>({base:{sha:base},head:{sha:head}}),commits:async()=>[{sha:head,parents:[{sha:base}]}],generate:async input=>{generated=input;return {saved:true};}
  });
  assert.equal(generated.startSha,base);assert.equal(generated.endSha,head);assert.equal(response.scope,'range');assert.equal(response.result.saved,true);
  await assert.rejects(nativeBridge({action:'generate',pr:'https://github.com/team/repo/pull/1',expectedHead:base,expectedBase:base,runner:'codex'},{token:async()=>'local',pull:async()=>({base:{sha:base},head:{sha:head}})}),/PR changed/);
  const result=await nativeBridge({action:'ask',runner:'claude',messages:[{role:'user',text:'why?',attachments:[{text:'selected',revision:head}]}],privateUnselected:'must not reach context'}, {model:async input=>{
    const {readFile}=await import('node:fs/promises');const data=JSON.parse(await readFile(input.agent+'/context.json','utf8'));
    assert.equal(data.messages[0].attachments[0].revision,head);assert.equal(data.privateUnselected,undefined);return {answer:'Explanation'};
  }});assert.equal(result.answer,'Explanation');
});

test('Markdown contract covers GFM, references, math and inert executable content',()=>{
  const md=createMarkdown({owner:'team',repo:'repo',revision:head});
  const source='| A | B |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n> [!NOTE]\n> alert\n\nFootnote[^1]\n\n[^1]: note\n\n$E=mc^2$\n\n@reviewer #12 [relative](src/a.js) ![image](img/a.png)\n\n```js\nconst a = 1;\n```\n\n```mermaid\nflowchart LR\n A-->B\n```\n\n<script>alert(1)</script> [bad](javascript:alert(1))';
  const html=md.render(source);
  for(const marker of ['<table>','task-list-item','markdown-alert','footnote','katex','hljs','language-mermaid',`/blob/${head}/src/a.js`,`/raw/${head}/img/a.png`,'https://github.com/reviewer','issues/12'])assert.ok(html.includes(marker),marker);
  assert.doesNotMatch(html,/<script>|href="javascript:/);
  const raw=md.render('<details open><summary>Details</summary><kbd>⌘</kbd><p>safe</p><img src="img/x.png" onerror="alert(1)"><a href="java&#x73;cript:alert(1)">bad</a></details>');
  assert.match(raw,/<details open/);assert.match(raw,/<summary>Details/);assert.match(raw,/<kbd>⌘/);assert.doesNotMatch(raw,/onerror|href="javascript:/);
  assert.equal(source.includes('**mutated**'),false);
});

test('scoped snapshot capture rejects merge-base substitution and pins rename/delete paths',async()=>{
  const end='d'.repeat(40),start='c'.repeat(40);let wrongBase=false;
  const github=githubClient({fetch:async url=>{
    const path=new URL(url).pathname;
    if(path.endsWith(`/compare/${base}...${head}`))return Response.json({merge_base_commit:{sha:base}});
    if(path.endsWith('/pulls/1/files'))return Response.json([{filename:'new.js',previous_filename:'old.js',status:'renamed'}]);
    if(path.endsWith('/pulls/1/commits'))return Response.json([{sha:end,parents:[{sha:start}]}]);
    if(path.endsWith(`/compare/${start}...${end}`))return Response.json({merge_base_commit:{sha:wrongBase?base:start},files:[{filename:'new.js',previous_filename:'old.js',status:'renamed'},{filename:'removed.js',status:'removed'}]});
    if(path.endsWith('/pulls/1'))return Response.json({base:{sha:base},head:{sha:head},changed_files:1});
    throw new Error('Unexpected '+path);
  }});
  const capture=await github.capture('token',access,{scope:'range',startSha:start,endSha:end});assert.equal(capture.startSha,start);assert.equal(capture.endSha,end);assert.equal(capture.files[0].base,'old.js');assert.equal(capture.files[1].head,null);
  wrongBase=true;await assert.rejects(github.capture('token',access,{scope:'range',startSha:start,endSha:end}),{status:409});
});

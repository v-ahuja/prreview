import { fail, notFound } from './errors.js';
import { isId, sourcePath } from './contracts.js';

// GitHub exposes no public "apply suggestion" REST mutation. Use its Git data
// API to create one commit for a validated batch and advance the branch without
// force. Never accept replacement text, authors or paths from the client.
export async function applySuggestions(github, reviews, token, identity, access, input) {
  if (!isId(input.actionKey) || !Array.isArray(input.commentIds) || !input.commentIds.length || input.commentIds.length>30 || new Set(input.commentIds).size!==input.commentIds.length) fail(422,'Choose 1–30 distinct suggestions.');
  const pull=await github.api(`${access.root}/pulls/${access.number}`,token);
  const head=pull.head;
  if (!head.repo) fail(409,'The source repository is unavailable.');
  const headRepo=await github.api(`/repositories/${head.repo.id}`,token);
  if (!headRepo.permissions?.push && !headRepo.permissions?.admin) notFound();
  const root=`/repos/${encodeURIComponent(headRepo.owner.login)}/${encodeURIComponent(headRepo.name)}`;
  const marker=`PR-Review-Action: ${input.actionKey}`;
  if (head.sha!==input.expectedHead) {
    const current=await github.api(`${root}/git/commits/${head.sha}`,token);
    if (current.message?.endsWith(marker) && current.parents?.[0]?.sha===input.expectedHead) return {sha:head.sha,reused:true};
    fail(409,'The branch changed. Refresh the suggestions before applying them.');
  }
  const conversation=await reviews.threads(token,access);
  const comments=await github.pages(`${access.root}/pulls/${access.number}/comments`,token);
  const selected=input.commentIds.map(id=> {
    const comment=comments.find(c=>c.id===id);
    const thread=conversation.threads.find(t=>t.comments.nodes.some(c=>c.databaseId===id));
    if (!comment || !thread || thread.isOutdated || thread.isResolved || comment.side!=='RIGHT' || comment.commit_id!==head.sha || comment.in_reply_to_id) fail(409,'A suggestion is outdated, resolved, or cannot be applied at this revision.');
    const fences=[...comment.body.matchAll(/^```suggestion(?:\r?\n)([\s\S]*?)^```\s*$/gm)];
    if (fences.length!==1) fail(422,'Choose comments containing exactly one suggestion fence.');
    sourcePath(comment.path);
    if (!Number.isSafeInteger(comment.line) || comment.line<1 || comment.start_side && comment.start_side!=='RIGHT') fail(422,'Invalid suggestion range.');
    return {comment,thread,text:fences[0][1].replace(/\r?\n$/,'')};
  });
  const entries=[];
  for (const path of new Set(selected.map(s=>s.comment.path))) {
    const original=await github.code(token,{root},head.sha,path);
    const eol=original.content.includes('\r\n')?'\r\n':'\n';
    const lines=original.content.split(eol);
    let boundary=Infinity;
    for (const s of selected.filter(s=>s.comment.path===path).sort((a,b)=>b.comment.line-a.comment.line)) {
      const end=s.comment.line, start=s.comment.start_line || end;
      if (start>end || end>=boundary || end>lines.length) fail(422,'Suggestions overlap or have invalid ranges.');
      boundary=start;
      lines.splice(start-1,end-start+1,...s.text.split(/\r?\n/));
    }
    const file=await github.api(`${root}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${head.sha}`,token);
    // Preserve executable mode, reject symlinks and submodules.
    const parent=await github.api(`${root}/git/commits/${head.sha}`,token);
    const tree=await github.api(`${root}/git/trees/${parent.tree.sha}?recursive=1`,token);
    if (tree.truncated) fail(422,'Repository tree exceeds the safe suggestion limit.');
    const entry=tree.tree.find(e=>e.path===path);
    if (!entry || !['100644','100755'].includes(entry.mode) || entry.sha!==file.sha) fail(422,'Only regular text files support suggestions.');
    entries.push({path,mode:entry.mode,type:'blob',content:lines.join(eol)});
  }
  const parent=await github.api(`${root}/git/commits/${head.sha}`,token);
  const tree=await github.api(`${root}/git/trees`,token,{method:'POST',body:{base_tree:parent.tree.sha,tree:entries}});
  const authors=[...new Map(selected.map(s=>[s.comment.user.id,s.comment.user])).values()];
  const trailers=authors.map(u=>`Co-authored-by: ${u.login} <${u.id}+${u.login}@users.noreply.github.com>`).join('\n');
  const commit=await github.api(`${root}/git/commits`,token,{method:'POST',body:{tree:tree.sha,parents:[head.sha],
    message:`Apply ${selected.length===1?'review suggestion':'review suggestions'}\n\n${trailers}\n\n${marker}`}});
  // The ref update rejects a branch which has advanced because our commit's
  // only parent is the previously observed head. Never set force:true.
  await github.api(`${root}/git/refs/heads/${head.ref.split('/').map(encodeURIComponent).join('/')}`,token,{method:'PATCH',body:{sha:commit.sha,force:false}});
  const unresolved=[];
  for (const {thread} of selected) {
    if (!thread.viewerCanResolve) { unresolved.push(thread.id); continue; }
    try { await github.graphql(token,'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}',{id:thread.id}); }
    catch { unresolved.push(thread.id); }
  }
  return {sha:commit.sha,unresolvedThreads:unresolved};
}

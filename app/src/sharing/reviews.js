import { fail, notFound } from './errors.js';
import { isSha, isId, sourcePath } from './contracts.js';
import { applySuggestions } from './suggestions.js';

const text = (value,max=65536) => { if (typeof value !== 'string' || !value.trim() || value.length>max || value.includes('\0')) fail(422,'Enter valid Markdown.'); return value; };
const id = value => { if (!Number.isSafeInteger(value) || value<1) fail(422,'Invalid GitHub identifier.'); return value; };
const commentFields = `id databaseId body author{login} commit{oid} originalCommit{oid} diffHunk outdated line startLine path url`;
const threadFields = `id isResolved isOutdated path line startLine diffSide startDiffSide viewerCanResolve viewerCanUnresolve
  comments(first:100){nodes{${commentFields}} pageInfo{hasNextPage endCursor}}`;
export function reviewService(github) {
  const call = (token,path,method,body) => github.api(path,token,{method,body});
  async function threads(token,access) {
    const result=[]; let cursor=null;
    for (let page=0;page<50;page++) {
      const data=await github.graphql(token,`query($owner:String!,$repo:String!,$number:Int!,$after:String){repository(owner:$owner,name:$repo){pullRequest(number:$number){id reviewThreads(first:100,after:$after){nodes{${threadFields}} pageInfo{hasNextPage endCursor}}}}}`,
        {owner:access.owner,repo:access.repo,number:access.number,after:cursor});
      const pull=data.repository?.pullRequest; if (!pull) notFound();
      result.push(...pull.reviewThreads.nodes);
      if (!pull.reviewThreads.pageInfo.hasNextPage) {
        for (const thread of result) {
          let info=thread.comments.pageInfo;
          for(let page=0;info?.hasNextPage;page++) {
            if(page>=49)fail(422,'Conversation exceeds the supported limit.');
            const more=await github.graphql(token,`query($id:ID!,$after:String){node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$after){nodes{${commentFields}} pageInfo{hasNextPage endCursor}}}}}`,{id:thread.id,after:info.endCursor});
            if(!more.node?.comments)notFound();
            thread.comments.nodes.push(...more.node.comments.nodes);info=more.node.comments.pageInfo;
          }
        }
        return {pullId:pull.id,threads:result};
      }
      cursor=pull.reviewThreads.pageInfo.endCursor;
    }
    fail(422,'This PR exceeds the supported conversation limit.');
  }
  async function fileViews(token,access) {
    let after=null;const viewed=[];
    for(let page=0;page<50;page++) {
      const data=await github.graphql(token,'query($owner:String!,$repo:String!,$number:Int!,$after:String){repository(owner:$owner,name:$repo){pullRequest(number:$number){files(first:100,after:$after){nodes{path viewerViewedState} pageInfo{hasNextPage endCursor}}}}}',{owner:access.owner,repo:access.repo,number:access.number,after});
      const files=data.repository?.pullRequest?.files;if(!files)notFound();
      viewed.push(...files.nodes.filter(f=>f.viewerViewedState==='VIEWED').map(f=>f.path));
      if(!files.pageInfo.hasNextPage)return viewed;after=files.pageInfo.endCursor;
    }
    fail(422,'PR file list exceeds the supported limit.');
  }
  async function workspace(token,access) {
    const path=`${access.root}/pulls/${access.number}`;
    const [pull,commits,files,comments,reviews,conversation,viewedFiles]=await Promise.all([
      github.api(path,token),github.pages(`${path}/commits`,token),github.pages(`${path}/files`,token),
      github.pages(`${access.root}/issues/${access.number}/comments`,token),github.pages(`${path}/reviews`,token),threads(token,access),fileViews(token,access)
    ]);
    if (pull.head.sha !== access.headSha || pull.base.sha !== access.baseSha) fail(409,'PR changed while loading. Refresh it.');
    const compare=await github.api(`${access.root}/compare/${access.baseSha}...${access.headSha}?per_page=1`,token);
    return {pull,commits,files,comments,reviews,viewedFiles,...conversation,mergeBaseSha:compare.merge_base_commit.sha,permissions:access.permissions};
  }
  async function action(token,identity,access,input) {
    const path=`${access.root}/pulls/${access.number}`;
    if (input.action === 'apply-suggestions') return applySuggestions(github,{threads},token,identity,access,input);
    // Persisted client action IDs make lost-response retries discoverable on GitHub.
    if (input.action==='review' && input.event==='COMMENT' && !input.body?.trim() && !input.comments?.length) fail(422,'Add a review comment.');
    if (['comment','line-comment','reply'].includes(input.action)) text(input.body);
    const creates=['comment','line-comment','reply','review'].includes(input.action);
    const marker=`<!-- pr-review-action:${input.actionKey} -->`;
    if (creates) {
      if (!isId(input.actionKey)) fail(422,'An action key is required.');
      const collection=input.action==='comment'?`${access.root}/issues/${access.number}/comments`:input.action==='review'?`${path}/reviews`:`${path}/comments`;
      const previous=(await github.pages(collection,token)).find(c=>String(c.user.id)===String(identity.user_id) && c.body?.endsWith(marker));
      if (previous) return previous;
      input={...input,body:`${input.body || ''}\n\n${marker}`};
    }
    if (!isSha(input.expectedHead) || input.expectedHead!==access.headSha) fail(409,'The PR changed. Your draft is preserved; refresh and re-anchor it before submitting.');
    const mutate = (route,method,body) => call(token,route,method,body);
    // Billing enforcement belongs here, after GitHub resolution. Inactive for
    // the individual release: await requireActiveSeat(identity, access.ownerId).
    switch(input.action) {
      case 'comment': return mutate(`${access.root}/issues/${access.number}/comments`,'POST',{body:text(input.body)});
      case 'description': {
        const pull=await github.api(path,token);
        if (String(pull.user.id)!==String(identity.user_id) && !access.permissions.push && !access.permissions.admin) notFound();
        return mutate(path,'PATCH',{body:typeof input.body==='string' && input.body.length<=65536 ? input.body : text(input.body)});
      }
      case 'line-comment': {
        const files=await github.pages(`${path}/files`,token);
        const anchor=validateAnchor(input,files,access.headSha);
        return mutate(`${path}/comments`,'POST',{body:text(input.body),...anchor});
      }
      case 'review': {
        if (!['COMMENT','APPROVE','REQUEST_CHANGES','PENDING'].includes(input.event)) fail(422,'Invalid review event.');
        if (!Array.isArray(input.comments) || input.comments.length>100) fail(422,'Invalid review comments.');
        const files=await github.pages(`${path}/files`,token);
        const comments=input.comments.map(comment => ({body:text(comment.body),...validateAnchor(comment,files,access.headSha,false)}));
        if (input.event==='COMMENT' && !input.body?.trim() && !comments.length) fail(422,'Add a review comment.');
        return mutate(`${path}/reviews`,'POST',{commit_id:access.headSha,...(input.event==='PENDING'?{}:{event:input.event}),
          body: input.body ? text(input.body) : '',comments});
      }
      case 'edit-review': {
        const review=await github.api(`${path}/reviews/${id(input.reviewId)}`,token);
        if (String(review.user.id)!==String(identity.user_id)) notFound();
        return mutate(`${path}/reviews/${input.reviewId}`,'PUT',{body:text(input.body)});
      }
      case 'submit-review':
      case 'delete-review': {
        const review=await github.api(`${path}/reviews/${id(input.reviewId)}`,token);
        if (String(review.user.id)!==String(identity.user_id) || review.state!=='PENDING') notFound();
        if (input.action==='delete-review') return mutate(`${path}/reviews/${input.reviewId}`,'DELETE');
        if (!['COMMENT','APPROVE','REQUEST_CHANGES'].includes(input.event)) fail(422,'Invalid review event.');
        return mutate(`${path}/reviews/${input.reviewId}/events`,'POST',{event:input.event,body:input.body ? text(input.body):''});
      }
      case 'reply': {
        const comments=await github.pages(`${path}/comments`,token);
        if (!comments.some(c=>c.id===id(input.commentId))) notFound();
        return mutate(`${path}/comments/${input.commentId}/replies`,'POST',{body:text(input.body)});
      }
      case 'edit-comment':
      case 'delete-comment': {
        if (!['issue','review'].includes(input.kind)) fail(422,'Invalid comment kind.');
        const collection=input.kind==='issue'?`${access.root}/issues/${access.number}/comments`:`${path}/comments`;
        const comments=await github.pages(collection,token);
        const comment=comments.find(c=>c.id===id(input.commentId));
        if (!comment && input.action==='delete-comment') return null;
        if (!comment || String(comment.user.id)!==String(identity.user_id)) notFound();
        const route=input.kind==='issue'?`${access.root}/issues/comments/${input.commentId}`:`${access.root}/pulls/comments/${input.commentId}`;
        return mutate(route,input.action==='edit-comment'?'PATCH':'DELETE',input.action==='edit-comment'?{body:text(input.body)}:undefined);
      }
      case 'resolve':
      case 'reopen': {
        const conversation=await threads(token,access);
        const thread=conversation.threads.find(t=>t.id===input.threadId);
        if (!thread) notFound();
        if (input.action==='resolve' && !thread.viewerCanResolve || input.action==='reopen' && !thread.viewerCanUnresolve) notFound();
        const operation=input.action==='resolve'?'resolveReviewThread':'unresolveReviewThread';
        return github.graphql(token,`mutation($id:ID!){${operation}(input:{threadId:$id}){thread{id isResolved}}}`,{id:thread.id});
      }
      case 'request-reviewers':
      case 'remove-reviewers': {
        if (!Array.isArray(input.reviewers) || !Array.isArray(input.teams) || [...input.reviewers,...input.teams].some(v=>typeof v!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(v)) || input.reviewers.length+input.teams.length>30) fail(422,'Enter GitHub usernames or team slugs.');
        return mutate(`${path}/requested_reviewers`,input.action==='remove-reviewers'?'DELETE':'POST',{reviewers:input.reviewers,team_reviewers:input.teams});
      }
      case 'viewed': {
        const files=await github.pages(`${path}/files`,token);
        if (!files.some(f=>f.filename===input.path)) notFound();
        const {pullId}=await threads(token,access);
        const operation=input.viewed?'markFileAsViewed':'unmarkFileAsViewed';
        return github.graphql(token,`mutation($id:ID!,$path:String!){${operation}(input:{pullRequestId:$id,path:$path}){clientMutationId}}`,{id:pullId,path:input.path});
      }
      default: fail(422,'Unknown review action.');
    }
  }
  return {workspace,action,threads};
}

export function validateAnchor(input,files,head,includeCommit=true) {
  sourcePath(input.path);
  if (!files.some(f=>f.filename===input.path)) fail(422,'Comment file is outside this PR.');
  const result={path:input.path,...(includeCommit?{commit_id:head}:{})};
  if (input.subjectType==='file') {
    // REST review batches do not support subject_type=file; send immediately.
    if (!includeCommit) fail(422,'Submit file comments immediately.');
    return {...result,subject_type:'file'};
  }
  if (!['LEFT','RIGHT'].includes(input.side) || !Number.isSafeInteger(input.line) || input.line<1) fail(422,'Choose a diff line.');
  Object.assign(result,{side:input.side,line:input.line});
  if (input.startLine!==undefined && input.startLine!==null) {
    if (!Number.isSafeInteger(input.startLine) || input.startLine<1 || input.startLine>input.line || !['LEFT','RIGHT'].includes(input.startSide)) fail(422,'Invalid comment range.');
    Object.assign(result,{start_line:input.startLine,start_side:input.startSide});
  }
  return result;
}

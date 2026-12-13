import {createMarkdown} from '../src/markdown.js';
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import 'highlight.js/styles/github.css';
import 'katex/dist/katex.min.css';
import 'markdown-it-github-alerts/styles/github-colors-light.css';
import 'markdown-it-github-alerts/styles/github-base.css';
const $=id=>document.getElementById(id),md=createMarkdown();
mermaid.initialize({startOnLoad:false,securityLevel:'strict',maxTextSize:50000,suppressErrorRendering:true,flowchart:{htmlLabels:false}});
let csrf,api,serial=0;
async function request(path,options={}) {
  const response=await fetch(api+path,{credentials:'include',...options});
  const data=await response.json();
  if(!response.ok)throw Object.assign(new Error(data.error||'Request failed.'),{status:response.status});
  return data;
}
const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node;};
async function prose(source,repository) {
  const node=document.createElement('div');node.innerHTML=DOMPurify.sanitize(md.render(source||'',{repository}));
  for(const code of node.querySelectorAll('pre>code.language-mermaid')) {
    try {const {svg}=await mermaid.render(`shared-${++serial}`,code.textContent);const figure=document.createElement('figure');figure.innerHTML=DOMPurify.sanitize(svg,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject','a']});code.parentElement.replaceWith(figure);}catch{}
  }
  return node;
}
async function start() {
  try {
    const configuration=await fetch('/sharing-config.json',{cache:'no-store'}).then(r=>r.json());
    const service=new URL(configuration.api);
    if(service.username||service.password||service.search||service.hash||service.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(service.hostname))throw new Error('The viewer API is not configured.');
    api=service.href.replace(/\/$/,'');
    const match=/^\/w\/([a-f0-9-]{36})$/.exec(location.pathname);
    if(!match)throw new Error('Open a version-specific walkthrough link.');
    const id=match[1];
    $('sign-in').onclick=()=>location.assign(api+'/auth/login?return='+encodeURIComponent('/w/'+id));
    $('sign-out').onclick=async()=>{try{await request('/auth/logout',{method:'POST',headers:{'X-CSRF-Token':csrf}});location.reload();}catch(e){$('status').textContent=e.message;}};
    const identity=await request('/v1/me');csrf=identity.csrfToken;$('identity').textContent='@'+identity.login;$('sign-out').hidden=false;
    const version=await request('/v1/walkthroughs/'+id);
    const repo=version.repository,repository={owner:repo.owner,repo:repo.name,revision:version.endSha||version.headSha};
    document.title=`${repo.owner}/${repo.name} #${version.number} — PR walkthrough`;
    $('status').textContent=`${repo.owner}/${repo.name} #${version.number} · ${version.scope||'full'} · ${version.headSha.slice(0,8)}${version.archived?' · Earlier PR revision':''} · Generated locally and shared by @${version.provenance.publisher||'unknown'}`;
    for(const [label,href]of [['Open in Mac app','prreview://walkthrough/'+id],['Open pull request',`https://github.com/${repo.owner}/${repo.name}/pull/${version.number}`]]){const link=text('a',label);link.href=href;link.style.marginRight='18px';$('links').append(link);}
    const renderPart=async(part,label)=>{
      const section=document.createElement('section');section.append(text('small',label),text('h2',part.title));
      section.append(await prose(part.explanation,repository));
      section.append(text('strong',part.file),text('pre',part.excerpt));
      for(const side of ['base','head']){const button=text('button',`View pinned ${side}`);button.onclick=async()=>{try{const result=await request(`/v1/walkthroughs/${id}/code?`+new URLSearchParams({file:part.file,side}));$('source-panel').hidden=false;$('source-panel').open=true;$('source-title').textContent=`${result.file} · ${result.sha.slice(0,8)}`;$('source').textContent=result.content;$('source-panel').scrollIntoView({behavior:'smooth'});}catch(e){$('status').textContent=e.message;}};section.append(button);}
      for(const beat of part.beats||[])section.append(await prose(beat.text,repository));
      if(part.takeaway)section.append(await prose(part.takeaway,repository));if(part.rule)section.append(await prose(part.rule,repository));
      const details=document.createElement('details');details.append(text('summary','Original Markdown'),text('pre',part.explanation));section.append(details);$('walkthrough').append(section);
    };
    await renderPart(version.result.anchor,'Anchor');
    for(const [index,slice]of version.result.slices.entries())await renderPart(slice,`${index+1}. ${slice.navLabel}`);
  }catch(error){$('status').textContent=error.message;$('status').classList.add('error');if(error.status===401){$('sign-in').hidden=false;$('status').textContent='Sign in with GitHub to check your current repository access.';}}
}
start();

import MarkdownIt from 'markdown-it';
import {safeMarkdownHTML} from './safe-markdown-html.js';
import footnote from 'markdown-it-footnote';
import tasks from 'markdown-it-task-lists';
import alerts from 'markdown-it-github-alerts';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import hljs from 'highlight.js/lib/common';

// Shared by server pages, the hosted reader, compose previews and the Mac's
// bounded rich-content view. Raw source is stored separately and never rewritten.
export function createMarkdown(context = {}) {
  const md = new MarkdownIt({html:true,linkify:true,typographer:false,highlight(code,language) {
    if (!language || ['mermaid','excalidraw','suggestion'].includes(language) || !hljs.getLanguage(language)) return '';
    return hljs.highlight(code,{language,ignoreIllegals:true}).value;
  }}).use(footnote).use(tasks,{enabled:false}).use(alerts).use(texmath,{engine:katex,delimiters:['dollars','brackets'],katexOptions:{trust:false,strict:'ignore',throwOnError:false,maxExpand:1000,maxSize:20}});
  md.core.ruler.after('inline','repository-links',state => {
    const {owner,repo,revision='HEAD'} = {...context,...state.env?.repository};
    if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return;
    const root=`https://github.com/${owner}/${repo}`;
    const base = `${root}/blob/${encodeURIComponent(revision)}/`;
    const visit = tokens => {
      for (const token of tokens) {
        if (token.type==='link_open' || token.type==='image') {
          const attribute=token.type==='image'?'src':'href',value=token.attrGet(attribute);
          if (value && !/^[a-z][a-z\d+.-]*:/i.test(value) && !value.startsWith('//') && !value.startsWith('#')) {
            const resolved = new URL(value,base);
            if (token.type==='image') resolved.pathname=resolved.pathname.replace('/blob/','/raw/');
            token.attrSet(attribute,resolved.href);
          }
        }
        if (token.children) visit(token.children);
      }
    };
    visit(state.tokens);
  });
  const originalText=md.renderer.rules.text || ((tokens,index)=>md.utils.escapeHtml(tokens[index].content));
  md.renderer.rules.text=(tokens,index,options,env,self)=> {
    const source=tokens[index].content;
    const {owner,repo}={...context,...env?.repository};
    if (!owner || !repo) return originalText(tokens,index,options,env,self);
    // Render references only in ordinary text, never inside an existing link.
    let inside=false;
    for (let i=0;i<index;i++) { if(tokens[i].type==='link_open') inside=true; if(tokens[i].type==='link_close') inside=false; }
    if (inside) return md.utils.escapeHtml(source);
    return md.utils.escapeHtml(source).replace(/(^|\s)(@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))|#([1-9]\d*))/g,(_m,space,label,login,number)=>`${space}<a href="${login?`https://github.com/${login}`:`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`}">${label}</a>`);
  };
  const fence=md.renderer.rules.fence;
  md.renderer.rules.fence=(tokens,index,options,env,self)=>{
    const language=tokens[index].info.trim();
    if(language==='math')return katex.renderToString(tokens[index].content,{displayMode:true,trust:false,throwOnError:false,maxExpand:1000,maxSize:20});
    if(language==='suggestion')return `<div class="review-suggestion"><strong>Suggested change</strong><pre><code>${md.utils.escapeHtml(tokens[index].content)}</code></pre></div>`;
    return fence(tokens,index,options,env,self);
  };
  for(const method of ['render','renderInline']){
    const original=md[method].bind(md);
    md[method]=(source,env={})=>safeMarkdownHTML(original(source,env),{...context,...env.repository});
  }
  return md;
}

import {createMarkdown} from '../src/markdown.js';
import DOMPurify from 'dompurify';
import mermaid from 'mermaid';
import 'highlight.js/styles/github.css';
import 'katex/dist/katex.min.css';
import 'markdown-it-github-alerts/styles/github-colors-light.css';
import 'markdown-it-github-alerts/styles/github-base.css';
const md=createMarkdown();
mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral',maxTextSize:50000,suppressErrorRendering:true,flowchart:{htmlLabels:false}});
let serial=0;
window.renderMarkdown=async (source,repository) => {
  const content=document.querySelector('main');
  content.innerHTML=DOMPurify.sanitize(md.render(source,{repository}),{ADD_TAGS:['math','semantics','annotation']});
  for(const code of content.querySelectorAll('pre>code.language-mermaid')) {
    try { const {svg}=await mermaid.render(`diagram-${++serial}`,code.textContent); const figure=document.createElement('figure'); figure.innerHTML=DOMPurify.sanitize(svg,{USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:['foreignObject','a']}); code.parentElement.replaceWith(figure); }
    catch { /* Preserve the source when a diagram cannot render. */ }
  }
};

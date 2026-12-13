import {parseFragment,serialize,serializeOuter} from 'parse5';

const tags=new Set(('a abbr b blockquote br caption code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img input ins kbd li ol p picture pre q rp rt ruby s samp section small source span strike strong sub summary sup table tbody td th thead tr ul var wbr svg path g circle rect line polyline polygon ellipse title math semantics annotation mrow mi mo mn ms mtext mspace mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts mtable mtr mtd maligngroup malignmark').split(' '));
const drop=new Set(['script','style','iframe','object','embed','template','noscript','form','textarea','button','select','option','foreignObject']);
const global=new Set(['class','id','title','lang','dir','role','aria-label','aria-hidden','aria-describedby']);
const specific={a:['href','name'],img:['src','alt','width','height'],source:['src','type'],input:['type','checked','disabled'],ol:['start'],li:['value'],td:['align','colspan','rowspan'],th:['align','colspan','rowspan'],details:['open'],svg:['viewBox','width','height','xmlns','version'],path:['d','fill','stroke','stroke-width'],g:['fill','stroke','transform'],circle:['cx','cy','r','fill'],rect:['x','y','width','height','fill'],line:['x1','x2','y1','y2','stroke'],polyline:['points','fill','stroke'],polygon:['points','fill','stroke'],ellipse:['cx','cy','rx','ry','fill'],annotation:['encoding']};
const styles=new Set(['height','width','min-width','max-width','min-height','max-height','top','bottom','left','right','position','margin-left','margin-right','margin-top','margin-bottom','padding-left','padding-right','vertical-align','font-size','font-weight','font-style','color','background-color','border-bottom-width','border-top-width','border-right-width','border-left-width']);
function safeStyle(value){return value.split(';').map(part=>part.split(':')).filter(parts=>parts.length===2&&styles.has(parts[0].trim())&&/^[a-z0-9 .%#(),+-]{1,100}$/i.test(parts[1])&&!/url|expression|fixed|absolute/i.test(parts[1])).map(parts=>parts.map(p=>p.trim()).join(':')).join(';');}
function safeURL(value,image,context){
  if(/[\x00-\x20\x7f]/.test(value))return null;
  if(value.startsWith('#'))return image?null:value;
  if(image&&/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value))return value;
  let url;try{url=new URL(value);}catch{
    if(value.startsWith('//'))return null;
    if(!context.owner||!context.repo)return value;
    const root=`https://github.com/${encodeURIComponent(context.owner)}/${encodeURIComponent(context.repo)}/${image?'raw':'blob'}/${encodeURIComponent(context.revision||'HEAD')}/`;
    try{url=new URL(value,root);}catch{return null;}
  }
  if(!['https:','http:',...(!image?['mailto:']:[])].includes(url.protocol)||url.username||url.password)return null;
  return url.href;
}
// Parse and serialize a complete rendered fragment, rather than filtering tags
// with regexes or sanitizing individual opening/closing HTML tokens. The same
// pure parser runs in Node and bundled browser/WKWebView rendering.
export function safeMarkdownHTML(value,context={}) {
  const root=parseFragment(value);
  function clean(parent){
    const output=[];
    for(const node of parent.childNodes||[]){
      if(node.nodeName==='#comment')continue;
      if(node.tagName){
        if(drop.has(node.tagName)){output.push({nodeName:'#text',value:serializeOuter(node),parentNode:parent});continue;}
        clean(node);
        if(!tags.has(node.tagName)){output.push(...(node.childNodes||[]));continue;}
        node.attrs=(node.attrs||[]).filter(attr=>!attr.namespace&&(global.has(attr.name)||(specific[node.tagName]||[]).includes(attr.name)||attr.name==='style')).flatMap(attr=>{
          if(attr.name==='href'||attr.name==='src'){const value=safeURL(attr.value,node.tagName!=='a',context);return value?[{...attr,value}]:[];}
          if(attr.name==='style'){const value=safeStyle(attr.value);return value?[{...attr,value}]:[];}
          if(['fill','stroke'].includes(attr.name)&&!/^(?:none|currentColor|#[a-f0-9]{3,8}|[a-z]+)$/i.test(attr.value))return [];
          return [attr];
        });
        if(node.tagName==='input'){
          if(node.attrs.find(a=>a.name==='type')?.value!=='checkbox')continue;
          if(!node.attrs.some(a=>a.name==='disabled'))node.attrs.push({name:'disabled',value:''});
        }
      }
      output.push(node);
    }
    parent.childNodes=output;for(const node of output)node.parentNode=parent;
  }
  clean(root);return serialize(root);
}

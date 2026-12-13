import {build} from 'esbuild';
import {mkdir,writeFile,cp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const target=fileURLToPath(new URL('../../macos/Sources/PRReview/Resources/Markdown/',import.meta.url));
await mkdir(target,{recursive:true});
await build({absWorkingDir:root,entryPoints:['client/native-markdown.js'],bundle:true,outdir:target,format:'iife',minify:true,target:['safari17'],loader:{'.woff':'file','.woff2':'file','.ttf':'file'},logLevel:'warning'});
await writeFile(target+'index.html',`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'"><link rel="stylesheet" href="native-markdown.css"><style>body{font:14px -apple-system;line-height:1.6;margin:16px;overflow-wrap:anywhere;color:#20232a;background:#fff}pre{overflow:auto;background:#f6f8fa;padding:12px}table{border-collapse:collapse}td,th{padding:6px 12px;border:1px solid #ddd}img,svg{max-width:100%;height:auto}blockquote{border-left:3px solid #ccc;padding-left:1em;margin-left:0}a{color:#0969da}</style><main></main><script src="native-markdown.js"></script></html>`);
console.log('Built shared Markdown resources for macOS.');

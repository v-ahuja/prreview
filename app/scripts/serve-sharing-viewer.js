import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {serveAsset} from '../src/assets.js';
const api=process.env.SHARING_API_URL;
if(!api)throw new Error('Set SHARING_API_URL to the API origin or Supabase function URL.');
const page=await readFile(new URL('../public/sharing.html',import.meta.url));
http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://viewer.local').pathname;
  const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self' ${new URL(api).origin}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`};
  if(path==='/sharing-config.json'){res.writeHead(200,{...headers,'Content-Type':'application/json'});res.end(JSON.stringify({api}));return;}
  if(path==='/'||/^\/w\/[a-f0-9-]{36}$/.test(path)){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'});res.end(page);return;}
  try{if(await serveAsset(req,res,path))return;}catch{}
  res.writeHead(404,headers);res.end('Not found');
}).listen(Number(process.env.PORT||3002),process.env.HOST||'127.0.0.1');

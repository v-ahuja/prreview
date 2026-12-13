import {test,expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {walkthrough} from '../demo/fixture.js';
const viewer='http://127.0.0.1:3102',api='http://127.0.0.1:3104',versionId=randomUUID();
let server;
test.beforeAll(async()=>{
  server=spawn(process.execPath,['scripts/serve-sharing-viewer.js'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,PORT:'3102',SHARING_API_URL:api},stdio:'pipe'});
  await expect.poll(async()=>{try{return (await fetch(viewer)).status;}catch{return 0;}}).toBe(200);
});
test.afterAll(async()=>{if(server){server.kill();await new Promise(resolve=>server.once('exit',resolve));}});

test('browser reader renders raw Markdown safely and retrieves only explicit pinned source',async({page})=>{
  const result=structuredClone(walkthrough);result.anchor.explanation+='\n\n|A|B|\n|---|---|\n|1|2|\n\n- [x] task\n\n> [!NOTE]\n> Useful\n\n$E=mc^2$\n\n```mermaid\nflowchart LR\n A-->B\n```\n\n<script>window.pwned=true</script> [unsafe](javascript:alert(1))';
  const reads=[];
  await page.route(api+'/**',async route=>{
    const url=new URL(route.request().url());reads.push(url.pathname+url.search);
    let data;
    if(url.pathname==='/v1/me')data={id:'42',login:'reader',csrfToken:'csrf'};
    else if(url.pathname.endsWith('/code'))data={file:'old.js',sha:'c'.repeat(40),content:'<script>source is text</script>'};
    else data={id:versionId,result,repository:{id:'100',owner:'team',name:'repo'},number:1,scope:'full',baseSha:'a'.repeat(40),headSha:'b'.repeat(40),endSha:'b'.repeat(40),archived:false,provenance:{publisher:'author'}};
    await route.fulfill({json:data,headers:{'Access-Control-Allow-Origin':viewer,'Access-Control-Allow-Credentials':'true'}});
  });
  await page.goto(viewer+'/w/'+versionId);
  await expect(page.locator('#identity')).toHaveText('@reader');
  await expect(page.locator('#walkthrough table').first()).toBeVisible();
  await expect(page.locator('#walkthrough .katex').first()).toBeVisible();
  await expect(page.locator('#walkthrough figure svg').first()).toBeVisible();
  await expect(page.locator('#walkthrough .markdown-alert').first()).toBeVisible();
  expect(await page.evaluate(()=>window.pwned)).toBeUndefined();
  expect(reads.some(path=>path.includes('/code'))).toBe(false);
  await page.getByRole('button',{name:'View pinned base'}).first().click();
  await expect(page.locator('#source')).toHaveText('<script>source is text</script>');
  await expect(page.locator('#source-title')).toHaveText('old.js · cccccccc');
  await expect(page.getByRole('link',{name:'Open in Mac app'})).toHaveAttribute('href','prreview://walkthrough/'+versionId);
  expect(await page.locator('a[href^="javascript:"]').count()).toBe(0);
});

test('signed-out reader returns through a fixed viewer path without token links',async({page})=>{
  await page.route(api+'/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/auth/login')return route.fulfill({contentType:'text/html',body:'<h1>GitHub sign-in</h1>'});
    return route.fulfill({status:401,json:{error:'Sign in.'},headers:{'Access-Control-Allow-Origin':viewer,'Access-Control-Allow-Credentials':'true'}});
  });
  await page.goto(viewer+'/w/'+versionId);
  await expect(page.getByRole('button',{name:'Sign in with GitHub'})).toBeVisible();
  await page.getByRole('button',{name:'Sign in with GitHub'}).click();
  await expect(page).toHaveURL(api+'/auth/login?return='+encodeURIComponent('/w/'+versionId));
  expect(new URL(page.url()).searchParams.has('token')).toBe(false);
});

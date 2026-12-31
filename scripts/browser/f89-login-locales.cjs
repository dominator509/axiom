const fs=require('fs'),cp=require('child_process');
const root=process.argv[2], binary=process.env.F89_BROWSER_BINARY;
const base='http://127.0.0.1:33093', sleep=ms=>new Promise(r=>setTimeout(r,ms));let browser,ws,passed=0;
const check=(name,v)=>{if(!v)throw Error(name);passed++;console.log('PASS '+name)};
async function main(){try{
 const args=['--headless','--disable-gpu','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','--renderer-process-limit=2','--user-data-dir='+root+'/profile','--remote-debugging-port=0',base+'/login'];
 browser=cp.spawn(binary,args,{stdio:['ignore','ignore',fs.openSync(root+'/browser-stderr.log','wx')]});
 for(let i=0;i<200&&!fs.existsSync(root+'/profile/DevToolsActivePort');i++){if(browser.exitCode!==null)throw Error('browser exited before CDP');await sleep(100)}
 const port=Number(fs.readFileSync(root+'/profile/DevToolsActivePort','utf8').split('\n')[0]);const version=await(await fetch('http://127.0.0.1:'+port+'/json/version')).json();ws=new WebSocket(version.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})});
 let seq=0;const pending=new Map();ws.addEventListener('message',e=>{let m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){let p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});
 const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));setTimeout(()=>reject(Error('CDP timeout '+method)),30000).unref()});
 let targets;for(let i=0;i<100;i++){targets=await send('Target.getTargets');if(targets.targetInfos.some(t=>t.url.startsWith(base)))break;await sleep(100)}
 const page=targets.targetInfos.find(t=>t.url.startsWith(base));if(!page)throw Error('local page missing');
 const processes=await send('SystemInfo.getProcessInfo');fs.writeFileSync(root+'/cdp-ready.json',JSON.stringify({browserPid:browser.pid,args,processes:processes.processInfo},null,2),{flag:'wx'});
 for(let i=0;i<150&&!fs.existsSync(root+'/sandbox-verified');i++)await sleep(100);
 check('renderer sandbox independently checked',fs.existsSync(root+'/sandbox-verified'));
 const session=(await send('Target.attachToTarget',{targetId:page.targetId,flatten:true})).sessionId;
 const evaljs=async expression=>{let r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},session);if(r.exceptionDetails)throw Error('browser evaluation failed: '+(r.exceptionDetails.exception?.description || r.exceptionDetails.text));return r.result.value};
 async function until(expr){for(let i=0;i<400;i++){if(await evaljs(expr))return true;await sleep(100)}return false}
 const {sample}=require('./f89-gradient-sampler.cjs');const {PNG}=require(process.env.F89_PNGJS_PATH);
 const locales=['en','es','ja','it','pt-BR','de'];let failures=0,blocked=[];
 ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method!=='Fetch.requestPaused'||m.sessionId!==session)return;const u=new URL(m.params.request.url);const ok=u.origin===base&&(u.pathname==='/login'||u.pathname.startsWith('/_next/')||u.pathname==='/api/auth/get-session');if(!ok)blocked.push(u.pathname);send(ok?'Fetch.continueRequest':'Fetch.failRequest',ok?{requestId:m.params.requestId}:{requestId:m.params.requestId,errorReason:'BlockedByClient'},session).catch(()=>{})});
 await send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]},session);await send('Page.enable',{},session);await send('Network.enable',{},session);
 for(const locale of locales){
  try{
   await send('Network.setExtraHTTPHeaders',{headers:{'Accept-Language':locale}},session);
   await send('Page.navigate',{url:base+'/login'},session);
   check(locale+' anonymous login loaded',await until("location.pathname==='/login'&&document.documentElement?.lang==="+JSON.stringify(locale)+"&&Boolean(document.querySelector('#email'))"));
   const setup=await evaljs("(()=>{const hiddenByDetails=x=>{for(let d=x.closest('details:not([open])');d;d=d.parentElement?.closest('details:not([open])')){const s=[...d.children].find(c=>c.tagName==='SUMMARY');if(!s||!s.contains(x))return true}return false};const s=[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].filter(x=>{const c=getComputedStyle(x);return !hiddenByDetails(x)&&x.tabIndex>=0&&!x.disabled&&!x.closest('[hidden],[inert],[aria-hidden=true],fieldset:disabled')&&c.display!=='none'&&c.visibility==='visible'&&x.getClientRects().length});window.__f89Elements=s;if(document.activeElement instanceof HTMLElement)document.activeElement.blur();return {total:s.length}})()");
   if(!setup.total)throw Error('no keyboard targets');
   const seen=new Set(),sequence=[];let first=null;
   for(let i=0;i<Math.min(setup.total+15,160);i++){
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
    const id=await evaljs('window.__f89Elements.indexOf(document.activeElement)');if(id>=0){if(first===null)first=id;else if(id===first)break;seen.add(id);sequence.push(id)}
   }
   const candidates=await evaljs("window.__f89Elements.map((x,i)=>({i,tag:x.tagName,role:x.getAttribute('role'),type:x.getAttribute('type')}))");
   const keyboard={total:setup.total,reached:seen.size,missing:candidates.filter(x=>!seen.has(x.i)),sequence};
   fs.writeFileSync(root+'/login-'+locale+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64'),{flag:'wx'});
   const contrast=await sample({send,evaljs,session,root,sleep,locale:'login-'+locale,PNG});
   fs.writeFileSync(root+'/login-'+locale+'.json',JSON.stringify({locale,keyboard,contrast},null,2),{flag:'wx'});
   const ok=keyboard.missing.length===0&&contrast.ok;console.log('LOGIN '+locale+' '+(ok?'PASS':'FAIL_OR_PARTIAL')+' keyboard='+keyboard.reached+'/'+keyboard.total+' contrast='+contrast.passed+'/'+contrast.failed+'/'+contrast.unknown+' excluded='+contrast.excluded);
   if(!ok)failures++;
  }catch(e){failures++;console.log('LOGIN '+locale+' ERROR '+e.message)}
 }
 fs.writeFileSync(root+'/blocked-paths.json',JSON.stringify([...new Set(blocked)],null,2),{flag:'wx'});
 console.log('SUMMARY setup_checks_passed='+passed+' locale_nonpass='+failures+' locale_total=6');if(failures)process.exitCode=1;
}catch(e){console.error('FAIL '+e.message);console.log('SUMMARY passed='+passed+' failed=1 skipped=0');process.exitCode=1}finally{if(ws)ws.close();if(browser){browser.kill('SIGTERM');await new Promise(r=>browser.once('exit',r))}}}
main();

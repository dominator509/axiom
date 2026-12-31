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
 const user=JSON.parse(fs.readFileSync(root+'/fixture-private.json','utf8'));
 check('login form hydrated',await until("location.pathname==='/login' && Object.keys(document.querySelector('#email')||{}).some(k=>k.startsWith('__reactProps$'))"));
 for(const [selector,value] of [['#email',user.email],['#password',user.password]])await evaljs('(()=>{const x=document.querySelector('+JSON.stringify(selector)+');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(x,'+JSON.stringify(value)+');x.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await evaljs("document.querySelector('#email').closest('form').requestSubmit()");
 check('actual dashboard login accepted',await until("location.pathname!=='/login'"));
 await send('Page.navigate',{url:base+'/settings'},session);
 check('actual settings locale control hydrated',await until("Boolean(document.querySelector('form[aria-label] select') && Object.keys(document.querySelector('form[aria-label]')||{}).some(k=>k.startsWith('__reactProps$')))"));
 const {PNG}=require(process.env.F89_PNGJS_PATH);
 const {sample}=require('./f89-gradient-sampler.cjs');
 const locales=['en','es','ja','it','pt-BR','de'];let nonpass=0;
 await send('Page.enable',{},session);
 for(const locale of locales){
  try{
   check(locale+' locale control ready',await until("Boolean(document.querySelector('form[aria-label] select')&&!document.querySelector('form[aria-label] select').disabled)"));
   await evaljs("(()=>{const f=document.querySelector('form[aria-label]'),a=f.querySelectorAll('select'),s=a[a.length-1];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,"+JSON.stringify(locale)+");s.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await evaljs("document.querySelector('form[aria-label]').requestSubmit()");
   check(locale+' save confirmed',await until("Boolean(document.querySelector('form[aria-label] [role=status]'))"));
   await send('Page.reload',{},session);
   check(locale+' saved locale reloaded',await until("(()=>{const x=document.querySelectorAll('form[aria-label] select');return document.documentElement?.lang==="+JSON.stringify(locale)+"&&x.length&&x[x.length-1].value==="+JSON.stringify(locale)+"})()"));
   await evaljs("document.querySelector('form[aria-label]').scrollIntoView({block:'center'})");
   fs.writeFileSync(root+'/gradient-page-'+locale+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64'),{flag:'wx'});
   const {passed,failed,unknown,excluded,ok,rows}=await sample({send,evaljs,session,root,sleep,locale,PNG});
   fs.writeFileSync(root+'/gradient-'+locale+'.json',JSON.stringify({locale,method:'glyph-masked rendered screenshot worst pixel in range rectangles',passed,failed,unknown,excluded,rows},null,2),{flag:'wx'});
   console.log('LOCALE '+locale+' '+(failed?'FAIL':unknown?'INDETERMINATE':'PASS')+' pass='+passed+' fail='+failed+' unknown='+unknown+' excluded='+excluded);
   if(!ok)nonpass++;
  }catch(e){nonpass++;console.log('LOCALE '+locale+' ERROR '+e.message)}
 }
 console.log('SUMMARY setup_checks_passed='+passed+' locales_with_failure_or_unknown='+nonpass+' locale_total=6');
 if(nonpass)process.exitCode=1;
}catch(e){console.error('FAIL '+e.message);console.log('SUMMARY passed='+passed+' failed=1 skipped=0');process.exitCode=1}finally{if(ws)ws.close();if(browser){browser.kill('SIGTERM');await new Promise(r=>browser.once('exit',r))}}}
main();

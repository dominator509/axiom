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
 const {sample}=require('./f89-gradient-sampler.cjs'); const {PNG}=require(process.env.F89_PNGJS_PATH); const locales=process.env.F89_CONTRAST_NEGATIVE==='1'?['en']:['en','es','ja','it','pt-BR','de'];let failures=0;
 await send('Page.enable',{},session);
 for(const locale of locales){
  try{
   check(locale+' locale control ready',await until("Boolean(document.querySelector('form[aria-label] select')&&!document.querySelector('form[aria-label] select').disabled)"));
   await evaljs("(()=>{const f=document.querySelector('form[aria-label]'),a=f.querySelectorAll('select'),s=a[a.length-1];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,"+JSON.stringify(locale)+");s.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await evaljs("document.querySelector('form[aria-label]').requestSubmit()");
   check(locale+' save confirmed',await until("Boolean(document.querySelector('form[aria-label] [role=status]'))"));
   await send('Page.reload',{},session);
   check(locale+' saved locale reloaded',await until("(()=>{const x=document.querySelectorAll('form[aria-label] select');return document.documentElement?.lang==="+JSON.stringify(locale)+"&&x.length&&x[x.length-1].value==="+JSON.stringify(locale)+"})()"));
   if(process.env.F89_CONTRAST_NEGATIVE==='1')await evaljs("document.querySelector('.nav-kicker').style.setProperty('color','#0c1a20','important')");
   const setup=await evaljs("(()=>{const hiddenByDetails=x=>{for(let d=x.closest('details:not([open])');d;d=d.parentElement?.closest('details:not([open])')){const s=[...d.children].find(c=>c.tagName==='SUMMARY');if(!s||!s.contains(x))return true}return false};const s=[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].filter(x=>{const c=getComputedStyle(x);return !hiddenByDetails(x)&&x.tabIndex>=0&&!x.disabled&&!x.closest('[hidden],[inert],[aria-hidden=true],fieldset:disabled')&&c.display!=='none'&&c.visibility==='visible'&&x.getClientRects().length});window.__f89Elements=s;const a=document.querySelector('a[href=\"#main-content\"]');if(!a)return null;a.focus();return {total:s.length,start:s.indexOf(a),locale:s.indexOf([...document.querySelectorAll('form[aria-label] select')].at(-1))}})()");
   if(!setup||setup.start<0||setup.locale<0)throw Error('tabbable controls missing');
   const seen=new Set([setup.start]),sequence=[setup.start];let captured=false;
   for(let i=0;i<Math.min(setup.total+15,160);i++){
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
    const id=await evaljs("window.__f89Elements.indexOf(document.activeElement)");
    if(id>=0){seen.add(id);sequence.push(id);if(id===setup.locale&&!captured){fs.writeFileSync(root+'/keyboard-'+locale+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64'),{flag:'wx'});captured=true}if(id===setup.start&&sequence.length>1)break}
   }
   const missing=await evaljs("window.__f89Elements.map((x,i)=>({i,tag:x.tagName,role:x.getAttribute('role'),type:x.getAttribute('type')}))");
   const keyboard={total:setup.total,reached:seen.size,missing:missing.filter(x=>!seen.has(x.i)),sequence};
   fs.writeFileSync(root+'/keyboard-'+locale+'.json',JSON.stringify(keyboard,null,2),{flag:'wx'});
   const contrast=await sample({send,evaljs,session,root,sleep,locale,PNG});
   fs.writeFileSync(root+'/contrast-'+locale+'.json',JSON.stringify(contrast,null,2),{flag:'wx'});
   console.log('LOCALE '+locale+' KEYBOARD '+(keyboard.missing.length===0&&captured?'PASS':'FAIL')+' reached='+keyboard.reached+'/'+keyboard.total+' CONTRAST '+(contrast.failed?'FAIL':contrast.unknown?'INDETERMINATE':'PASS')+' pass='+contrast.passed+' fail='+contrast.failed+' unknown='+contrast.unknown);
   if(keyboard.missing.length||!captured||!contrast.ok)failures++;
  }catch(e){failures++;console.log('LOCALE '+locale+' ERROR '+e.message);try{fs.writeFileSync(root+'/error-'+locale+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64'),{flag:'wx'})}catch{}}
 }
 console.log('SUMMARY setup_checks_passed='+passed+' locales_with_failure_or_unknown='+failures+' locale_total='+locales.length);
 if(failures)process.exitCode=1;
}catch(e){console.error('FAIL '+e.message);console.log('SUMMARY passed='+passed+' failed=1 skipped=0');process.exitCode=1}finally{if(ws)ws.close();if(browser){browser.kill('SIGTERM');await new Promise(r=>browser.once('exit',r))}}}
main();

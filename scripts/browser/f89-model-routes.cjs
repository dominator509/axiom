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
 const {sample}=require('./f89-gradient-sampler.cjs');const {PNG}=require(process.env.F89_PNGJS_PATH);
 const locales=['en','es','ja','it','pt-BR','de'];
 if(!/^[0-9a-f-]{36}$/.test(user.modelId||''))throw Error('synthetic model identifier missing');
 const model='/models/'+user.modelId;const routes=[['profile',model],...['agents','calendar','cascades','consent','experiments','playbook','scraping','team','triggers'].map(x=>[x,model+'/'+x])];
 let failures=0,activePath='/settings';
 const allowApi=/^\/api\/(?:auth\/(?:get-session|sign-in\/email)|v1\/(?:ui-locale|health|ready|brand|models(?:\/stats\/count)?|members(?:\/.*)?|my-shifts(?:\/.*)?|audit(?:\/.*)?|incidents(?:\/.*)?|digests(?:\/.*)?|killswitch(?:\/.*)?|org-settings))$/;
 let blocked=[];
 ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method!=='Fetch.requestPaused'||m.sessionId!==session)return;const u=new URL(m.params.request.url);const ok=u.origin===base&&(u.pathname===activePath||u.pathname.startsWith('/_next/')||allowApi.test(u.pathname)||(m.params.request.method==='GET'&&[('/api/v1/models/'+user.modelId),('/api/v1/models/'+user.modelId+'/moderation/rules')].includes(u.pathname)));if(!ok)blocked.push(u.pathname);send(ok?'Fetch.continueRequest':'Fetch.failRequest',ok?{requestId:m.params.requestId}:{requestId:m.params.requestId,errorReason:'BlockedByClient'},session).catch(()=>{})});
 await send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]},session);await send('Page.enable',{},session);
 for(const locale of locales){
  try{
   activePath='/settings';await send('Page.navigate',{url:base+'/settings'},session);
   check(locale+' settings ready',await until("location.pathname==='/settings' && Boolean(document.querySelector('form[aria-label] select') && Object.keys(document.querySelector('form[aria-label]')||{}).some(k=>k.startsWith('__reactProps$')))"));
   await evaljs("(()=>{const f=document.querySelector('form[aria-label]'),a=f.querySelectorAll('select'),s=a[a.length-1];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,"+JSON.stringify(locale)+");s.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await evaljs("document.querySelector('form[aria-label]').requestSubmit()");
   check(locale+' save confirmed',await until("Boolean(document.querySelector('form[aria-label] [role=status]'))"));
   for(const [slug,path] of routes){
    const before=blocked.length;
    try{
     activePath=path;await send('Page.navigate',{url:base+path},session);
     check(locale+' '+slug+' loaded',await until("location.pathname==="+JSON.stringify(path)+" && document.documentElement?.lang==="+JSON.stringify(locale)+" && document.readyState==='complete' && Boolean(document.querySelector('#main-content h1'))"));
     const state=await evaljs("(()=>({heading:document.querySelector('#main-content h1')?.innerText||'',alerts:document.querySelectorAll('#main-content [role=alert]').length,mainTextLength:document.querySelector('#main-content')?.innerText.length||0}))()");
     let geometry=null;
     if(slug==='calendar'){
      geometry=await evaljs("(()=>{const g=[...document.querySelectorAll('#main-content div')].find(x=>x.style.display==='grid'&&x.style.gridTemplateColumns.startsWith('repeat(7,'));if(!g)return null;const labels=[...g.querySelectorAll('span.mono')];const rects=labels.map(x=>{const a=x.getBoundingClientRect(),c=x.parentElement.parentElement.getBoundingClientRect();return {left:a.left,right:a.right,top:a.top,bottom:a.bottom,cellLeft:c.left,cellRight:c.right}});let violations=rects.filter(r=>r.left<r.cellLeft-.5||r.right>r.cellRight+.5).length;for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){const a=rects[i],b=rects[j];if(Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1&&Math.min(a.right,b.right)-Math.max(a.left,b.left)>1)violations++}return {labels:rects.length,violations,scrollWidth:g.scrollWidth,clientWidth:g.clientWidth}})()");
      if(!geometry||geometry.labels<28)throw Error('calendar geometry unavailable');
     }
     const setup=await evaljs("(()=>{const hiddenByDetails=x=>{for(let d=x.closest('details:not([open])');d;d=d.parentElement?.closest('details:not([open])')){const s=[...d.children].find(c=>c.tagName==='SUMMARY');if(!s||!s.contains(x))return true}return false};const s=[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].filter(x=>{const c=getComputedStyle(x);return !hiddenByDetails(x)&&x.tabIndex>=0&&!x.disabled&&!x.closest('[hidden],[inert],[aria-hidden=true],fieldset:disabled')&&c.display!=='none'&&c.visibility==='visible'&&x.getClientRects().length});window.__f89Elements=s;const a=document.querySelector('a[href=\"#main-content\"]');if(!a)return null;a.focus();return {total:s.length,start:s.indexOf(a),calendarRegion:s.indexOf([...document.querySelectorAll('#main-content [role=region]')].find(x=>x.style.display==='grid'))}})()");
     if(!setup||setup.start<0)throw Error('skip link missing');const seen=new Set([setup.start]),sequence=[setup.start];let calendarScroll=null;
     for(let i=0;i<Math.min(setup.total+15,160);i++){
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,nativeVirtualKeyCode:9},session);
      const id=await evaljs('window.__f89Elements.indexOf(document.activeElement)');if(id>=0){seen.add(id);sequence.push(id);if(slug==='calendar'&&id===setup.calendarRegion&&geometry.scrollWidth>geometry.clientWidth){for(let k=0;k<6;k++){await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,nativeVirtualKeyCode:39},session);await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,nativeVirtualKeyCode:39},session)}await sleep(350);calendarScroll=await evaljs('window.__f89Elements['+setup.calendarRegion+'].scrollLeft>0')}if(id===setup.start&&sequence.length>1)break}
     }
     const candidates=await evaljs("window.__f89Elements.map((x,i)=>({i,tag:x.tagName,role:x.getAttribute('role'),type:x.getAttribute('type')}))");
     const keyboard={total:setup.total,reached:seen.size,missing:candidates.filter(x=>!seen.has(x.i)),sequence,calendarScroll};
     await evaljs("document.querySelector('#main-content').scrollIntoView({block:'start'})");
     fs.writeFileSync(root+'/'+locale+'-'+slug+'.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64'),{flag:'wx'});
     const contrast=await sample({send,evaljs,session,root,sleep,locale:locale+'-'+slug,PNG});
     const result={locale,route:path,state,geometry,keyboard,contrast,blockedPaths:[...new Set(blocked.slice(before))]};
     fs.writeFileSync(root+'/'+locale+'-'+slug+'.json',JSON.stringify(result,null,2),{flag:'wx'});
     const ok=keyboard.missing.length===0&&contrast.ok&&state.alerts===0&&(!geometry||(geometry.violations===0&&setup.calendarRegion>=0&&(geometry.scrollWidth<=geometry.clientWidth||calendarScroll===true)));
     console.log('ROUTE '+locale+' '+slug+' '+(ok?'PASS':'FAIL_OR_PARTIAL')+' keyboard='+keyboard.reached+'/'+keyboard.total+' contrast='+contrast.passed+'/'+contrast.failed+'/'+contrast.unknown+' excluded='+contrast.excluded+' alerts='+state.alerts+' geometryViolations='+(geometry?.violations??'n/a')+' blocked='+result.blockedPaths.length);
     if(!ok)failures++;
    }catch(e){failures++;console.log('ROUTE '+locale+' '+slug+' ERROR '+e.message)}
   }
  }catch(e){failures++;console.log('LOCALE '+locale+' ERROR '+e.message)}
 }
 fs.writeFileSync(root+'/blocked-paths.json',JSON.stringify([...new Set(blocked)],null,2),{flag:'wx'});
 console.log('SUMMARY setup_checks_passed='+passed+' route_or_locale_nonpass='+failures+' planned_routes='+routes.length+' locales='+locales.length);
 if(failures)process.exitCode=1;
}catch(e){console.error('FAIL '+e.message);console.log('SUMMARY passed='+passed+' failed=1 skipped=0');process.exitCode=1}finally{if(ws)ws.close();if(browser){browser.kill('SIGTERM');await new Promise(r=>browser.once('exit',r))}}}
main();

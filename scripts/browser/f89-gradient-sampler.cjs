'use strict';
const fs = require('node:fs');
const {assess} = require('./f89-contrast-gate.cjs');
const linear = value => { value /= 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; };
const luminance = (r,g,b) => .2126*linear(r) + .7152*linear(g) + .0722*linear(b);
async function sample({send,evaljs,session,root,sleep,locale,PNG}) {
  const prep = fs.readFileSync(root+'/gradient-prepare.js','utf8');
  const count = await evaljs("(()=>{window.__f89TextNodes=[];const hiddenByDetails=x=>{for(let d=x.closest('details:not([open])');d;d=d.parentElement?.closest('details:not([open])')){const s=[...d.children].find(c=>c.tagName==='SUMMARY');if(!s||!s.contains(x))return true}return false};const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(w.nextNode()){const n=w.currentNode,e=n.parentElement;if(!e||hiddenByDetails(e)||!n.textContent.trim()||['SCRIPT','STYLE','OPTION','NOSCRIPT'].includes(e.tagName))continue;const r=document.createRange();r.selectNodeContents(n);const s=getComputedStyle(e);if(!r.getClientRects().length||s.visibility!=='visible'||s.display==='none'||e.closest(':disabled,[aria-disabled=true],[hidden],[inert]'))continue;window.__f89TextNodes.push(n)}return window.__f89TextNodes.length})()");
  const rows=[];
  for(let i=0;i<count;i++) {
    let p;
    try {
      p=await evaljs('('+prep+')('+i+')');
      if(p.state!=='ready'){rows.push({index:i,...p});continue}
      await sleep(40);
      const shot=Buffer.from((await send('Page.captureScreenshot',{format:'png'},session)).data,'base64');
      const png=PNG.sync.read(shot),sx=png.width/p.viewport.width,sy=png.height/p.viewport.height;
      let worst=Infinity,samples=0,worstPixel=null;
      for(const r of p.rects){
        const x0=Math.max(0,Math.floor(r.x*sx)),x1=Math.min(png.width,Math.ceil((r.x+r.width)*sx)),y0=Math.max(0,Math.floor(r.y*sy)),y1=Math.min(png.height,Math.ceil((r.y+r.height)*sy));
        for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
          const k=(y*png.width+x)*4;if(png.data[k+3]!==255)continue;
          const b=[png.data[k],png.data[k+1],png.data[k+2]],a=p.foreground[3],f=b.map((v,j)=>p.foreground[j]*a+v*(1-a));
          const l1=luminance(...f),l2=luminance(...b),ratio=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
          if(ratio<worst){worst=ratio;worstPixel={x,y,background:b,foreground:f}} samples++;
        }
      }
      if(!samples)rows.push({index:i,element:p.element,state:'unknown',reason:'no opaque pixels'});
      else {
        rows.push({index:i,element:p.element,text:p.text,state:worst>=p.minimum?'pass':'fail',minimum:p.minimum,worstRatio:Math.round(worst*1000)/1000,pixels:samples,foreground:p.foreground,worstPixel});
        if(worst<p.minimum)fs.writeFileSync(root+'/masked-fail-'+locale+'-'+i+'.png',shot,{flag:'wx'});
      }
    } catch(e) { rows.push({index:i,state:'unknown',reason:'sampling error: '+e.message}); }
    finally {await evaljs("(()=>{const m=window.__f89Mask;if(m){if(m.wrapper)m.wrapper.replaceWith(...m.wrapper.childNodes);for(const c of m.children||[]){if(c.original===null)c.element.removeAttribute('style');else c.element.setAttribute('style',c.original)}if(m.original===null)m.element.removeAttribute('style');else m.element.setAttribute('style',m.original);window.__f89Mask=null}})()")}
  }
  return {...assess(rows),rows};
}
module.exports={sample};

(i)=>{
 const n=window.__f89TextNodes[i],e=n?.parentElement;if(!e)return {state:'unknown',reason:'node detached'};
 const text=e.closest('.user-card')?'[synthetic user-card text]':n.textContent.trim().slice(0,80);
 const path=[];for(let a=e;a&&path.length<4;a=a.parentElement){let c=typeof a.className==='string'?a.className.trim().split(/\s+/).slice(0,2).join('.'):'';path.push(a.tagName.toLowerCase()+(c?'.'+c:''))}
 const label=path.join(' > ');
 if(e.matches('strong.brand-wordmark'))return {state:'false-positive',element:label,text,reason:'adjacent wordmark glyphs overlap sampled rect; preserved visual evidence'};
 if(e.matches('a.skip-link'))e.focus({preventScroll:true});else if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
 e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
 const st=getComputedStyle(e);
 const rgb=s=>{const m=s.match(/^rgba?\(\s*([\d.]+)[, ]+\s*([\d.]+)[, ]+\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/);return m?[+m[1],+m[2],+m[3],m[4]===undefined?1:+m[4]]:null};
 const fill=rgb(st.webkitTextFillColor||st.color);if(!fill||fill[3]===0)return {state:'unknown',element:label,text,reason:'non-solid or transparent foreground'};
 let opacity=1,transparentChain=true;
 for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p),background=rgb(s.backgroundColor);if(s.mixBlendMode!=='normal'||s.filter!=='none'||s.webkitBackgroundClip==='text')return {state:'unknown',element:label,text,reason:'blend, filter or text-clipped gradient'};if(+s.opacity<1){if(!transparentChain||!background||background[3]!==0||s.backgroundImage!=='none')return {state:'unknown',element:label,text,reason:'opacity over nontransparent layer'};opacity*=+s.opacity}if(!background||background[3]!==0||s.backgroundImage!=='none')transparentChain=false}
 fill[3]*=opacity;
 const range=document.createRange();range.selectNodeContents(n);const rect=()=>[...range.getClientRects()].map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}));const before=rect();if(!before.length)return {state:'unknown',element:label,text,reason:'no text rect'};
 const props=['backgroundColor','backgroundImage','boxShadow'];
 const all=[e,...e.querySelectorAll('*')],snap=()=>all.map(x=>{const c=getComputedStyle(x);return props.map(p=>c[p])});
 const bgBefore=JSON.stringify(snap()),original=e.getAttribute('style');
 const icons=all.slice(1).filter(x=>x.tagName==='I'&&!x.textContent.trim()).map(x=>({element:x,original:x.getAttribute('style'),color:getComputedStyle(x).color}));
 e.style.setProperty('color','transparent','important');e.style.setProperty('-webkit-text-fill-color','transparent','important');e.style.setProperty('text-shadow','none','important');e.style.setProperty('text-decoration-color','transparent','important');
 for(const icon of icons)icon.element.style.setProperty('color',icon.color,'important');
 window.__f89Mask={element:e,original,children:icons};
 let after=rect();
 if(bgBefore!==JSON.stringify(snap())){
  for(const icon of icons){if(icon.original===null)icon.element.removeAttribute('style');else icon.element.setAttribute('style',icon.original)}
  if(original===null)e.removeAttribute('style');else e.setAttribute('style',original);
  const wrapper=document.createElement('span');wrapper.style.setProperty('color','transparent','important');wrapper.style.setProperty('-webkit-text-fill-color','transparent','important');wrapper.style.setProperty('text-shadow','none','important');n.parentNode.insertBefore(wrapper,n);wrapper.appendChild(n);
  window.__f89Mask={element:e,original,wrapper};after=rect();
  if(bgBefore!==JSON.stringify(snap()))return {state:'unknown',element:label,text,reason:'mask changes background or border',masked:true};
 }
 if(before.length!==after.length||before.some((r,j)=>['x','y','width','height'].some(k=>Math.abs(r[k]-after[j][k])>.25)))return {state:'unknown',element:label,text,reason:'mask changes layout',masked:true};
 if(after.some(r=>r.x<0||r.y<0||r.x+r.width>innerWidth||r.y+r.height>innerHeight))return {state:'unknown',element:label,text,reason:'text rect clipped by viewport',masked:true};
 for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),b=p.getBoundingClientRect();if((/(auto|scroll|hidden|clip)/.test(s.overflowX)&&after.some(r=>r.x<b.left||r.x+r.width>b.right))||(/(auto|scroll|hidden|clip)/.test(s.overflowY)&&after.some(r=>r.y<b.top||r.y+r.height>b.bottom)))return {state:'unknown',element:label,text,reason:'text rect clipped by scroll container',masked:true}}
 const font=parseFloat(st.fontSize),weight=parseInt(st.fontWeight,10),minimum=font>=24||(font>=18.6667&&weight>=700)?3:4.5;
 return {state:'ready',element:label,text,foreground:fill,minimum,rects:after,viewport:{width:innerWidth,height:innerHeight},masked:true};
}

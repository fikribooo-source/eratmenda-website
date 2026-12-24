/* Movement for the page. Nothing here holds content: if this script stops, the page still shows everything.
   How it stays smooth: whatever follows the scroll is a scroll-driven animation in the stylesheet, run by the browser itself.
   This script only switches the discrete things (which word, which hours, which section) and starts short animations on a press.
   Browsers without scroll-driven animations get the same positions from follow(), one small write per frame while the page moves. */
(function(){
"use strict";
const root=document.documentElement,one=(s,r=document)=>r.querySelector(s),all=(s,r=document)=>[...r.querySelectorAll(s)];
const calmQuery=matchMedia("(prefers-reduced-motion: reduce)");
const calm=()=>calmQuery.matches;
const part=(name,fn)=>{try{fn()}catch(e){console.warn("motion: "+name+" is off",e)}};
const play=(el,frames,opts)=>{if(el&&!calm()&&el.animate)return el.animate(frames,{easing:"cubic-bezier(.2,.8,.2,1)",...opts})};

const NATIVE=!!(window.CSS&&CSS.supports&&CSS.supports("animation-timeline:view()")&&CSS.supports("timeline-scope:--a"));
/* ---------- one listener for the scroll ----------
   A part is {measure(), scroll(y), stop()}. Sizes are read in measure() only. */
const parts=[];let queued=0,stopTimer=0,moving=false;
const pass=()=>{queued=0;const y=scrollY;for(const p of parts)if(p.scroll)p.scroll(y)};
const wake=()=>{if(!queued)queued=requestAnimationFrame(pass)};
const stopped=()=>{moving=false;for(const p of parts)if(p.stop)p.stop();if(due){due=false;measureAll()}};
let due=false;
addEventListener("scroll",()=>{moving=true;clearTimeout(stopTimer);stopTimer=setTimeout(stopped,320);wake()},{passive:true});
function measureAll(){for(const p of parts)if(p.measure)p.measure();wake()}
calmQuery.addEventListener("change",measureAll);

/* The opening line and its two buttons sit on the first screen when there is room, otherwise on the green field below. */
part("opening line",()=>{
  const text=one("#heroText"),grid=one(".hero-grid"),about=one(".about-in");
  const short=matchMedia("(max-width:600px) and (max-height:779px),(min-width:601px) and (max-width:900px) and (max-height:859px)");
  const put=()=>{(short.matches?about:grid).append(text)};
  put();short.addEventListener("change",put);
  /* phones: the way to the shop joins the two buttons, so it stays readable beside the opening hours */
  const foot=one(".hp-foot"),side=one(".hours-side"),slim=matchMedia("(max-width:600px)");
  const move=()=>(slim.matches?one(".hero-actions"):side).append(foot);
  move();slim.addEventListener("change",move);
});

/* ---------- the door ----------
   The drum's angle, the pictures, the water and the growing green follow the scroll by themselves (see "the pinned stretch" in the stylesheet).
   Here: the word, the mark and the hours change with the scene, a chosen word scrolls to its stop, and a hand can turn the drum. */
const Door={index:0};
part("door",()=>{
  const track=one("#heroTrack"),pin=one("#heroPin"),door=one("#door"),hands=all(".hand",door),about=one("#about");
  const words=all(".word"),marks=all(".mark",door),cells=all(".hours-cell"),scenes=all(".scene",door);
  /* the same distances as in the stylesheet, in hundredths of the screen height */
  const STOP=[0,55,110],TURN=[[8,48],[62,102]],GREEN=[118,146],END=176;
  let pinned=false,top=0,unit=8,shown=-1,lock=-1,mode="";

  function measure(){
    const t=track.getBoundingClientRect(),p=pin.getBoundingClientRect(),d=door.getBoundingClientRect(),extra=t.height-p.height;
    pinned=!calm()&&extra>200;
    top=t.top+scrollY-parseFloat(getComputedStyle(root).scrollPaddingTop||0);unit=extra/END;
    const cx=d.left-p.left+d.width/2,cy=d.top-p.top+d.height/2;
    door.style.setProperty("--cover",(Math.hypot(Math.max(cx,p.width-cx),Math.max(cy,p.height-cy))/(d.width*.382)*1.04).toFixed(2));
    const next=!pinned?"free":NATIVE?"native":"follow";
    if(next!==mode){mode=next;door.classList.toggle("is-free",mode==="free"&&!calm());Follow.clear()}
  }
  function show(i){
    if(i===shown)return;shown=Door.index=i;door.dataset.scene=i;
    words.forEach((w,n)=>w.setAttribute("aria-pressed",String(n===i)));
    [[marks,"is-on"],[cells,"is-current"],[scenes,"is-on"]].forEach(([set,c])=>set.forEach((el,n)=>el.classList.toggle(c,n===i)));
  }
  let under=null;
  function scroll(y){
    if(!pinned){if(under!==false)about.classList.toggle("is-under",under=false);return}
    const u=(y-top)/unit,now=u<(TURN[0][0]+TURN[0][1])/2?0:u<(TURN[1][0]+TURN[1][1])/2?1:2,below=u<(GREEN[0]+GREEN[1])/2;
    if(lock<0)show(now);
    if(below!==under)about.classList.toggle("is-under",under=below);
    if(mode==="follow")Follow.to(u);
  }
  /* only for browsers without scroll-driven animations: a tight chase of the same curve, never backwards */
  const Follow=(()=>{
    const dial=one(".dial-turn",door),water=one(".door-water",door),bloom=one(".bloom",door),text=one(".about-in");
    const clamp=(x)=>x<0?0:x>1?1:x,ease=x=>x<.5?2*x*x:1-2*(1-x)*(1-x),span=(u,a)=>clamp((u-a[0])/(a[1]-a[0]));
    let at=null,want=0,frame=0,last=0;
    function draw(u){
      const pos=120*(ease(span(u,TURN[0]))+ease(span(u,TURN[1]))),mix=[1,span(u,[25.3,30.6]),span(u,[79.4,84.7])];
      dial.style.transform="rotate("+pos.toFixed(2)+"deg)";
      scenes.forEach((s,i)=>{s.style.transform="rotate("+(pos-i*120).toFixed(2)+"deg)";s.style.opacity=i<2&&mix[i+1]===1?0:mix[i]});
      const w=span(u,[8,34.3]);water.style.transform="translateY("+(w*46).toFixed(1)+"%)";water.style.opacity=1-span(u,[28.2,34.3]);
      const g=span(u,GREEN),c=parseFloat(door.style.getPropertyValue("--cover"))||6;
      bloom.style.opacity=clamp(g*7);bloom.style.transform="scale("+(1+(c-1)*g*g).toFixed(3)+")";text.style.opacity=span(u,[142,148]);
    }
    function run(now){const dt=Math.min(.05,(now-last)/1000||.016);last=now;
      at=Math.abs(want-at)>40?want:at+(want-at)*(1-Math.exp(-dt*45));if(Math.abs(want-at)<.05)at=want;
      draw(at);frame=at===want?0:requestAnimationFrame(run)}
    return{to(u){want=Math.max(0,Math.min(END,u));if(at===null)at=want;if(!frame){last=performance.now();frame=requestAnimationFrame(run)}},
      clear(){cancelAnimationFrame(frame);frame=0;at=null;[dial,water,bloom,text,...scenes].forEach(e=>{e.style.transform=e.style.opacity=""})}};
  })();

  /* choose a scene: the word answers at once and the page scrolls to that scene's stop, which turns the drum */
  function go(i){
    show(i);if(!pinned)return;
    lock=i;scrollTo({top:Math.ceil(top+unit*STOP[i]),behavior:"smooth"});
    clearTimeout(go.t);go.t=setTimeout(()=>{if(!moving)free()},500);
  }
  const free=()=>{lock=-1;wake()};
  words.forEach((w,i)=>w.addEventListener("click",()=>go(i)));
  ["wheel","touchmove"].forEach(t=>addEventListener(t,()=>{if(!held&&lock>=0)free()},{passive:true}));

  /* a hand on the door: drag to turn, tap for the next scene, tap a mark on the dial for that scene.
     The hand turns a wrapper; on release the wrapper eases home while the page scrolls to the nearest scene. */
  let held=false,box=null,from=0,turned=0,moved=0,speed=0,stamp=0,paint=0;
  const wrap=a=>((a+180)%360+360)%360-180,angle=e=>Math.atan2(e.clientY-box.y,e.clientX-box.x)*180/Math.PI;
  const turn=()=>{paint=0;hands.forEach(h=>h.style.transform=turned?"rotate("+turned.toFixed(1)+"deg)":"")};
  door.addEventListener("pointerdown",e=>{
    if(e.button||!e.isPrimary)return;
    const b=door.getBoundingClientRect();box={x:b.left+b.width/2,y:b.top+b.height/2};
    held=true;moved=turned=speed=0;from=angle(e);stamp=e.timeStamp;
  });
  addEventListener("pointermove",e=>{
    if(!held||!e.isPrimary)return;
    const a=angle(e),d=wrap(a-from);
    if(!moved&&Math.abs(d)<3)return;
    if(!moved){try{door.setPointerCapture(e.pointerId)}catch(_){}door.classList.add("is-held")}
    from=a;moved+=Math.abs(d);if(calm())return;
    /* past the first and last scene the drum gives way only a little */
    const next=turned+d,stiff=shown===0&&next<0||shown===2&&next>0;turned+=stiff?d*.25:d;
    speed=speed*.6+d/Math.max(8,e.timeStamp-stamp)*.4;stamp=e.timeStamp;
    if(!paint)paint=requestAnimationFrame(turn);
  },{passive:true});
  const release=e=>{
    if(!held||!e.isPrimary)return;held=false;
    const steps=Math.max(-1,Math.min(1,Math.round((turned+speed*160)/110))),was=turned;
    door.classList.remove("is-held");turned=0;turn();
    if(e.type==="pointercancel")return;
    if(!moved||calm()&&!was){const m=e.target.closest&&e.target.closest(".mark");return go(m?+m.dataset.go:(shown+1)%3)}
    if(steps)go(Math.max(0,Math.min(2,shown+steps)));
  };
  addEventListener("pointerup",release);addEventListener("pointercancel",release);
  show(0);
  parts.push({measure,scroll,stop:free});
});

/* ---------- header: marks the section you are in; and the small door at the end of the page ---------- */
part("header",()=>{
  const bar=one(".navbar"),nav=one("#navLinks"),links=all("a",nav),dock=one("#dock"),mark=one(".nav-line",nav);
  /* on phones and tablets the headings are a row that slides: keep the one you are in at its middle */
  const slide=i=>{if(nav.scrollWidth<=nav.clientWidth+2)return;const a=links[i];
    nav.scrollTo({left:a?a.offsetLeft-(nav.clientWidth-a.offsetWidth)/2:0,behavior:calm()?"auto":"smooth"})};

  /* the green line: glides to a heading; the first time, and after a change of size or language, it is simply put there */
  let spots=[];
  const underline=(i,glide)=>{const p=spots[i];if(!p||!glide)mark.classList.remove("is-on");if(!p)return;
    mark.style.transform="translateX("+p[0]+"px) scaleX("+p[1]/100+")";if(!mark.classList.contains("is-on")){mark.getBoundingClientRect();mark.classList.add("is-on")}};

  const secs=links.map(a=>one(a.getAttribute("href")));
  const SCENE={laundry:0,fastfood:1,parcel:2};
  let tops=[],line=0,end=0,cur=-2,scene=0,state="";
  function measure(){
    const y=scrollY;tops=secs.map(s=>s?s.getBoundingClientRect().top+y:1e9);
    line=innerHeight*.35;end=document.body.scrollHeight-innerHeight;
    const now=links.map(a=>{const pad=parseFloat(getComputedStyle(a).paddingLeft)||0;return[a.offsetLeft+pad,a.offsetWidth-pad*2]});
    if(String(now)!==String(spots)){spots=now;if(cur>=0)underline(cur,false)}
  }
  function scroll(y){
    let c=-1;for(let i=0;i<tops.length;i++)if(tops[i]<=y+line)c=i;
    if(c!==cur){cur=c;underline(c,true);links.forEach((a,i)=>{a.classList.toggle("active",i===c);i===c?a.setAttribute("aria-current","true"):a.removeAttribute("aria-current")});slide(c)}
    const id=c<0?"":secs[c].id;if(id in SCENE)scene=SCENE[id];else if(c<0)scene=Door.index;
    const on=y>tops[0]-90,atEnd=y>end-260;
    const s=[on,atEnd,scene].join();
    if(s!==state){state=s;
      bar.classList.toggle("is-slim",on);dock.classList.toggle("is-on",atEnd);
      dock.dataset.scene=scene}
  }
  dock.addEventListener("click",()=>{scrollTo({top:0,behavior:"instant"});one(".brand").focus({preventScroll:true})});
  parts.push({measure,scroll});
});

/* ---------- businesses: sliding doors ---------- */
part("shopfront",()=>{
  const front=one("#shopfront"),bays=all(".bay",front),wide=matchMedia("(min-width:901px)");
  const open=i=>{if(front.dataset.open!==String(i))front.dataset.open=i};
  bays.forEach((bay,i)=>{
    let touch=false;
    bay.addEventListener("pointerenter",e=>{if(e.pointerType==="mouse")open(i)});
    bay.addEventListener("pointerdown",e=>{touch=e.pointerType!=="mouse"});
    bay.addEventListener("focusin",()=>open(i));
    /* a press opens a closed door; a press on an open one goes in */
    one(".bay-visual",bay).addEventListener("click",()=>{
      if(wide.matches&&touch&&front.dataset.open!==String(i))return open(i);
      one(".text-link",bay).click();
    });
  });
  parts.push({measure(){
    if(!wide.matches)return;const W=front.clientWidth;
    bays.forEach(b=>{const v=one(".bay-visual",b),h=v.clientHeight-34;b.style.setProperty("--small",(Math.min(W*.24-36,h)/Math.min(W*.52-44,h)).toFixed(3))});
  }});
});

/* ---------- menu: the dish slides in ---------- */
part("menu",()=>{
  const stage=one("#menuStage"),art=one("#menuArt"),grid=one("#foodGrid"),bar=one("#menuFilters");
  let shown=null;
  document.addEventListener("em:menu",e=>{
    const d=e.detail||{},q=(d.query||"").trim(),now=art.dataset.art+"/"+art.dataset.slug;
    grid.classList.toggle("is-wide",!!q||d.category==="All");
    if(shown!==null&&now!==shown)play(art.firstElementChild,[{transform:"translateX(9%) rotate(5deg)",opacity:0},{opacity:1,offset:.4},{transform:"none",opacity:1}],{duration:340});
    shown=now;
  });
  bar.addEventListener("click",e=>{const chip=e.target.closest(".chip")||one('[aria-pressed="true"]',bar);if(!chip)return;
    requestAnimationFrame(()=>{
      const b=bar.getBoundingClientRect(),s=stage.getBoundingClientRect();
      /* phones: bring the picture back under the names when the choice was made from further down */
      if(getComputedStyle(bar).position==="sticky"&&s.top<b.bottom-2)scrollTo({top:scrollY+s.top-b.bottom,behavior:"instant"});
      const on=one('[aria-pressed="true"]',bar);
      if(on&&bar.scrollWidth>bar.clientWidth)bar.scrollTo({left:on.offsetLeft-(bar.clientWidth-on.offsetWidth)/2,behavior:calm()?"auto":"smooth"});
    })});
});

/* ---------- parcel route: the parcel comes in with the scroll (stylesheet), then goes where you send it (one animation along the road);
   scrolling back up lets it go again, and it returns along the road to where the scroll has it ---------- */
part("route",()=>{
  const route=one("#route"),parcel=one("#routeParcel"),cards=all(".collect-card"),wide=matchMedia("(min-width:901px)"),ROAD={};
  all(".road g[data-to]",route).forEach(g=>ROAD[g.dataset.to]=one("path",g));
  const line={};let fork=0,topY=0,vh=1,chosen=null,trip=null,low=0;
  const put=p=>{parcel.style.transform="translate("+p[0].toFixed(1)+"px,"+p[1].toFixed(1)+"px)"};
  function measure(){
    const r=route.getBoundingClientRect(),w=r.width,h=r.height;topY=r.top+scrollY;vh=innerHeight;
    const at=el=>{const b=el.getBoundingClientRect();return[b.left-r.left+b.width/2,b.top-r.top+b.height/2]};
    const shop=at(one(".stop-shop i",route)),mid=c=>{const b=c.getBoundingClientRect();return b.top-r.top+b.height/2};
    /* where the road divides: on a phone, halfway between the two turnings */
    const split=wide.matches?[w*.64,h/2]:[shop[0],(mid(cards[0])+mid(cards[1]))/2];
    cards.forEach(c=>{const k=c.dataset.point,b=c.getBoundingClientRect(),pts=[shop,split];
      if(wide.matches){const p=ROAD[k],L=p.getTotalLength(),stop=b.left-r.left-parcel.offsetWidth*.42;
        for(let n=1;n<=40;n++){const q=p.getPointAtLength(L*n/40),x=q.x/1000*w,y=q.y/600*h;if(x>stop){pts.push([stop,y]);break}pts.push([x,y])}}
      else pts.push([shop[0],b.top-r.top+b.height/2],[b.left-r.left+4,b.top-r.top+b.height/2]);
      const run=[0];for(let n=1;n<pts.length;n++)run.push(run[n-1]+Math.hypot(pts[n][0]-pts[n-1][0],pts[n][1]-pts[n-1][1]));
      line[k]={pts,run,len:run[run.length-1]}});
    fork=line.telisai.run[1];
    [["--x0",shop[0]],["--y0",shop[1]],["--x1",split[0]],["--y1",split[1]]].forEach(([n,v])=>parcel.style.setProperty(n,v.toFixed(1)+"px"));
    if(!wide.matches)route.style.setProperty("--end",Math.round(h-line.keramut.pts[2][1]-(innerWidth>600?13:10))+"px");
    if(trip)trip.a.cancel();trip=null;
    if(chosen){put(line[chosen].pts[line[chosen].pts.length-1])}
  }
  const pointAt=(k,s)=>{const l=line[k];let n=1;while(n<l.run.length-1&&l.run[n]<s)n++;
    const f=Math.max(0,Math.min(1,(s-l.run[n-1])/(l.run[n]-l.run[n-1]||1))),a=l.pts[n-1],b=l.pts[n];return[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]};
  /* the road between two distances on one branch, both ways */
  const stretch=(k,from,to)=>{const l=line[k],inside=l.run.map((d,n)=>[d,l.pts[n]]).filter(([d])=>d>Math.min(from,to)+1&&d<Math.max(from,to)-1);if(to<from)inside.reverse();
    return[[from,pointAt(k,from)],...inside,[to,pointAt(k,to)]].map(([s,p])=>({k,s,p}))};
  /* where the scroll itself has the box: f runs from 0 at the shop to 1 where the road divides */
  const flow=y=>{const[a,b]=line.telisai.pts,d=y+vh-topY,from=wide.matches?a[1]:a[1]+vh*.5,to=wide.matches?a[1]+vh*.47:b[1]+vh*.5,f=Math.max(0,Math.min(1,(d-from)/(to-from)));
    return{f,p:[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]}};
  const onScreen=()=>{const c=getComputedStyle(parcel),m=new DOMMatrixReadOnly(c.transform),t=c.translate.split(" ").map(parseFloat);return[m.m41+(t[0]||0),m.m42+(t[1]||0)]};
  const along=way=>{const run=[0];for(let n=1;n<way.length;n++)run.push(run[n-1]+Math.hypot(way[n].p[0]-way[n-1].p[0],way[n].p[1]-way[n-1].p[1]));return{run,len:run[run.length-1]}};
  function where(){
    if(trip){const f=trip.a.effect.getComputedTiming().progress;
      if(f!==null&&trip.a.playState==="running"){const d=f*trip.len;let n=1;while(n<trip.run.length-1&&trip.run[n]<d)n++;
        const a=trip.way[n-1],b=trip.way[n],q=(d-trip.run[n-1])/(trip.run[n]-trip.run[n-1]||1);return{k:a.k===b.k?a.k:b.k,s:a.s+(b.s-a.s)*q}}}
    if(chosen)return{k:chosen,s:line[chosen].len};
    const t=new DOMMatrixReadOnly(getComputedStyle(parcel).transform),o=line.telisai.pts[0];return{k:"telisai",s:Math.max(0,Math.min(fork,Math.hypot(t.m41-o[0],t.m42-o[1])))};
  }
  function send(k){
    const now=where(),end=line[k].len;if(chosen===k&&(!trip||now.k===k))if(!trip||trip.a.playState!=="running"||now.s>fork)return;
    const way=now.k!==k&&now.s>fork+1?[...stretch(now.k,now.s,fork),...stretch(k,fork,end).slice(1)]:stretch(k,now.s,end);
    if(trip&&trip.back)way[0]={...way[0],p:onScreen()};
    chosen=k;low=scrollY;route.dataset.to=k;cards.forEach(c=>c.setAttribute("aria-pressed",String(c.dataset.point===k)));
    if(trip)trip.a.cancel();trip=null;
    parcel.classList.add("is-sent");put(way[way.length-1].p);
    if(calm()||!parcel.animate)return;
    const{run,len}=along(way);if(len<2)return;
    const a=parcel.animate(way.map((w,n)=>({transform:"translate("+w.p[0].toFixed(1)+"px,"+w.p[1].toFixed(1)+"px)",offset:run[n]/len})),{duration:Math.max(480,Math.min(1250,380+len*.95)),easing:"cubic-bezier(.45,.05,.25,1)"});
    trip={a,way,run,len};
  }
  /* the scroll takes the box over at once; the way back is laid on top of it and fades to nothing, so the page may keep moving meanwhile */
  function letGo(y){
    const from=where(),way=stretch(from.k,from.s,fork),split=way[way.length-1].p,now=flow(y).p;
    chosen=null;delete route.dataset.to;cards.forEach(c=>c.setAttribute("aria-pressed","false"));
    if(trip)trip.a.cancel();trip=null;
    parcel.classList.remove("is-sent");parcel.style.transform="";
    if(calm())return;
    if(!NATIVE)put(now);
    const{run,len}=along(way);if(len<2||!parcel.animate)return;
    const a=parcel.animate(way.map((w,n)=>{const t=run[n]/len;return{translate:(w.p[0]-split[0]+(split[0]-now[0])*(1-t)).toFixed(1)+"px "+(w.p[1]-split[1]+(split[1]-now[1])*(1-t)).toFixed(1)+"px",offset:t}}),{duration:Math.max(420,Math.min(900,320+len*.7)),easing:"cubic-bezier(.35,.05,.25,1)"});
    trip={a,way,run,len,back:true};
  }
  cards.forEach(c=>c.addEventListener("click",()=>send(c.dataset.point)));
  parts.push({measure,scroll(y){
    if(!line.telisai)return;
    if(chosen){low=Math.max(low,y);if(y<low-24&&flow(y).f<1)letGo(y);return}
    if(!NATIVE&&!calm())put(flow(y).p);
  }});
});

/* a section's pictures are decoded while it is still a screen or two away, so nothing is unpacked in the middle of a scroll */
part("near",()=>{
  const address=el=>el.currentSrc||el.src||(getComputedStyle(el).backgroundImage.match(/url\("(data:[^"]+)"\)/)||[])[1],done=new Set();
  const ready=u=>{if(!u||done.has(u))return;done.add(u);const i=new Image();i.src=u;if(i.decode)i.decode().catch(()=>{})};
  const seen=new IntersectionObserver(list=>list.forEach(e=>{
    e.target.classList.toggle("is-near",e.isIntersecting);
    if(!e.isIntersecting||e.target._ready)return;e.target._ready=true;
    const go=()=>{all('[class*="i-"],img',e.target).concat(e.target).forEach(el=>ready(address(el)));
      if(e.target.id==="menuStage")all('template[id^="art-menu-"]').forEach(t=>{const i=t.content.querySelector("img");if(i)ready(i.getAttribute("src"))})};
    window.requestIdleCallback?requestIdleCallback(go,{timeout:400}):go();
  }),{rootMargin:"150% 0px"});
  ["#shopfront","#machine","#menuStage","#route"].forEach(s=>seen.observe(one(s)));
});

/* Sizes: now, when fonts and pictures are in, and when the width changes. A height change while the page moves
   (a phone's address bar sliding away) waits until it stops. */
measureAll();
let again=0;const later=()=>{if(moving){due=true;return}cancelAnimationFrame(again);again=requestAnimationFrame(measureAll)};
let width=innerWidth;
addEventListener("resize",()=>{if(innerWidth!==width){width=innerWidth;moving=false}later()});
addEventListener("load",later);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(later);
document.addEventListener("em:lang",later);
if(window.ResizeObserver){let h=0;new ResizeObserver(()=>{const now=document.body.scrollHeight;if(h&&now!==h)later();h=now}).observe(document.body)}
window.emMotion=true;
})();

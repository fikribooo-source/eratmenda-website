/* Movement for the page. Nothing here holds content: if this script stops, the page still shows everything.
   Smoothness rules: one frame loop for everything that follows the scroll or a finger, asleep when nothing moves;
   sizes are measured once and again only when the page changes size; frames write transform and opacity, nothing else. */
(function(){
"use strict";
const root=document.documentElement,one=(s,r=document)=>r.querySelector(s),all=(s,r=document)=>[...r.querySelectorAll(s)];
const calmQuery=matchMedia("(prefers-reduced-motion: reduce)");
const calm=()=>calmQuery.matches;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const part=(name,fn)=>{try{fn()}catch(e){console.warn("motion: "+name+" is off",e)}};
const play=(el,frames,opts)=>{if(el&&!calm()&&el.animate)return el.animate(frames,{easing:"cubic-bezier(.2,.8,.2,1)",...opts})};

/* ---------- the shared loop ----------
   A mover is {measure(), step(dt, y) -> true while it still moves}. dt is in seconds, so 60 and 120 Hz screens feel the same. */
const movers=[];let frame=0,last=0,scrolled=0,dir=1,lastY=scrollY,jump=true;
const wake=()=>{if(!frame){last=0;frame=requestAnimationFrame(tick)}};
function tick(now){
  const dt=last?Math.min(.05,(now-last)/1000):1/60;last=now;
  const y=scrollY;if(y!==lastY){dir=y>lastY?1:-1;lastY=y}
  let busy=now-scrolled<400;
  for(const m of movers)if(m.step(dt,y,now))busy=true;
  jump=false;
  frame=busy?requestAnimationFrame(tick):0;
}
const idleFor=now=>now-scrolled;
addEventListener("scroll",()=>{scrolled=performance.now();wake()},{passive:true});
const measureAll=()=>{movers.forEach(m=>m.measure&&m.measure());jump=true;wake()};
/* links inside the page jump straight to their section; nothing in between plays */
document.addEventListener("click",e=>{const a=e.target.closest&&e.target.closest('a[href^="#"]');if(a)jump=true},true);
addEventListener("hashchange",()=>{jump=true;wake()});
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
   One number drives everything: how far the drum is turned. Wash sits at 0, Eat at 120, Collect at 240 degrees.
   Scrolling sets where the drum should be; the drum follows with a short, time-based lag, so a mouse wheel's steps become one turn.
   When scrolling stops part-way, the drum finishes the turn in the direction it was going. */
const Door={index:0,out:0};
part("door",()=>{
  const track=one("#heroTrack"),pin=one("#heroPin"),door=one("#door"),dial=one(".door-dial",door),water=one(".door-water",door),bloom=one(".bloom",door),about=one(".about-in"),aboutBox=one("#about");
  const words=all(".word"),marks=all(".mark",door),cells=all(".hours-cell"),scenes=all(".scene",door),STEP=120;
  const wrap=a=>((a+180)%360+360)%360-180;
  /* scroll share of each stop: rest, turn, rest, turn, rest */
  const REST=[0,.5,.95],smooth=x=>x*x*(3-2*x);
  const angleAt=p=>p<.09?0:p<.42?STEP*smooth((p-.09)/.33):p<.56?STEP:p<.88?STEP+STEP*smooth((p-.56)/.32):2*STEP;
  let pinned=false,top=0,turn=1,leave=1,cover=4,box={x:0,y:0};
  let pos=0,vel=0,goal=0,lock=-1,lockTime=0,held=false,tilt=0,tiltVel=0,out=0,outGoal=0,drawn="",shown=-1;

  function measure(){
    const y=scrollY,t=track.getBoundingClientRect(),p=pin.getBoundingClientRect(),d=door.getBoundingClientRect();
    const extra=t.height-p.height;pinned=!calm()&&extra>200;
    top=t.top+y-parseFloat(getComputedStyle(root).scrollPaddingTop||0);
    turn=extra*.62;leave=extra-turn;
    const cx=d.left-p.left+d.width/2,cy=d.top-p.top+d.height/2;
    cover=Math.hypot(Math.max(cx,p.width-cx),Math.max(cy,p.height-cy))/(d.width*.382)*1.03;
    box={x:d.left+d.width/2,y:d.top+y+d.height/2,pinY:cy};
  }
  function show(i){
    if(i===shown)return;shown=Door.index=i;
    words.forEach((w,n)=>w.setAttribute("aria-pressed",String(n===i)));
    [[marks,"is-on"],[cells,"is-current"],[scenes,"is-on"]].forEach(([set,c])=>set.forEach((el,n)=>el.classList.toggle(c,n===i)));
  }
  function draw(){
    dial.style.transform=`rotate3d(0,0,1,${pos.toFixed(2)}deg)`;
    let wet=0;
    scenes.forEach((s,i)=>{
      const r=wrap(pos-i*STEP),seen=clamp((78-Math.abs(r))/36,0,1);
      if(i===0)wet=seen;
      s.style.opacity=seen.toFixed(3);
      if(seen)s.style.transform=`rotate3d(0,0,1,${r.toFixed(2)}deg)`;
    });
    /* the water stays level while the drum turns, leans with it, and drains as the scene leaves */
    water.style.opacity=wet.toFixed(3);
    if(wet)water.style.transform=`translate3d(0,${((1-wet)*34).toFixed(2)}%,0) rotate(${tilt.toFixed(2)}deg)`;
    const g=out*out;
    bloom.style.opacity=clamp(out*7,0,1).toFixed(3);
    bloom.style.transform=`scale3d(${(1+(cover-1)*g).toFixed(3)},${(1+(cover-1)*g).toFixed(3)},1)`;
    about.style.opacity=pinned?clamp(out*5-4,0,1).toFixed(3):1;
    aboutBox.classList.toggle("is-under",pinned&&out<.5);
  }
  function step(dt,y,now){
    if(pinned&&!held){
      const p=clamp((y-top)/turn,0,1),want=angleAt(p),q=(y-top-turn)/leave,open=clamp((q-.04)/.42,0,1);
      if(lock>=0&&now-lockTime>250&&idleFor(now)>160)lock=-1;
      if(jump){lock=-1;goal=want<60?0:want<180?120:240;pos=goal;vel=0;out=outGoal=q>.3?1:0}
      else if(lock>=0){goal=lock*STEP;outGoal=0}
      else{
        const f=want%STEP/STEP,base=Math.floor(want/STEP)*STEP;
        if(idleFor(now)>180){
          goal=!f?want:dir>0?(f>.3?base+STEP:base):(f<.7?base:base+STEP);
          outGoal=open>0&&open<1?(q>.3?1:0):open;
        }else{
          /* never turn against the way the page is moving */
          goal=dir>0?Math.max(want,Math.min(goal,want+STEP)):Math.min(want,Math.max(goal,want-STEP));
          if(Math.abs(goal-want)>STEP*.72)goal=want;
          outGoal=dir>0?Math.max(open,Math.min(outGoal,open+.45)):Math.min(open,Math.max(outGoal,open-.45));
        }
      }
    }
    if(calm()){pos=goal;vel=tilt=0;out=outGoal;show(((Math.round(pos/STEP)%3)+3)%3);draw();return false}
    /* following a scroll: quick and without bounce. A chosen word or a stop: a heavier drum that lands with a trace of give. */
    const follow=pinned&&lock<0&&idleFor(now)<=180,w=follow?17:10.5,z=follow?1:.88;
    let left=dt;
    while(left>0){const h=Math.min(.008,left);left-=h;
      if(!held){vel+=((goal-pos)*w*w-2*z*w*vel)*h;pos+=vel*h}else vel*=1-Math.min(1,h*9);
      tiltVel+=(clamp(vel,-500,500)*.9-tilt*46-tiltVel*6.5)*h;tilt+=tiltVel*h;
      out+=(outGoal-out)*(1-Math.exp(-h*13));
    }
    if(Math.abs(outGoal-out)<.0015)out=outGoal;
    Door.out=out;
    const still=!held&&Math.abs(goal-pos)<.05&&Math.abs(vel)<.8&&Math.abs(tilt)<.1&&Math.abs(tiltVel)<.8;
    if(still){pos=goal;vel=tilt=tiltVel=0}
    if(lock<0)show(((Math.round((held?pos:goal)/STEP)%3)+3)%3);
    const key=pos.toFixed(2)+tilt.toFixed(2)+out.toFixed(3);
    if(key!==drawn){drawn=key;draw()}
    return !still||out!==outGoal;
  }
  /* choose a scene: the word answers at once, the drum turns the short way, the page scrolls to that scene's point */
  function go(i){
    show(i);
    if(!pinned){goal=i*STEP;goal=pos+wrap(goal-pos);wake();return}
    pos=i*STEP-wrap(i*STEP-pos);goal=i*STEP;lock=i;lockTime=performance.now();
    scrollTo({top:Math.round(top+turn*REST[i]),behavior:calm()?"auto":"smooth"});wake();
  }
  words.forEach((w,i)=>w.addEventListener("click",()=>go(i)));
  /* a hand on the page always wins over a chosen word */
  ["wheel","touchmove"].forEach(t=>addEventListener(t,()=>{if(!held)lock=-1},{passive:true}));

  /* a hand on the door: drag to turn, tap for the next scene, tap a mark on the dial for that scene */
  let from=0,moved=0,stamp=0,cy=0;
  const angle=e=>Math.atan2(e.clientY-cy,e.clientX-box.x)*180/Math.PI;
  door.addEventListener("pointerdown",e=>{
    if(e.button||!e.isPrimary)return;
    const b=door.getBoundingClientRect();cy=b.top+b.height/2;box.x=b.left+b.width/2;
    held=true;moved=0;from=angle(e);stamp=e.timeStamp;
  });
  addEventListener("pointermove",e=>{
    if(!held||!e.isPrimary)return;
    const a=angle(e),d=wrap(a-from);
    if(!moved&&Math.abs(d)<3)return;
    if(!moved){try{door.setPointerCapture(e.pointerId)}catch(_){}door.classList.add("is-held")}
    from=a;moved+=Math.abs(d);if(calm())return;
    pos+=d;vel=clamp(vel*.55+d/Math.max(8,e.timeStamp-stamp)*450,-700,700);stamp=e.timeStamp;wake();
  },{passive:true});
  const release=e=>{
    if(!held||!e.isPrimary)return;held=false;door.classList.remove("is-held");
    if(e.type==="pointercancel"&&!moved)return wake();
    if(!moved||calm()){const m=e.target.closest&&e.target.closest(".mark");return go(m?+m.dataset.go:(shown+1)%3)}
    go(((Math.round((pos+vel*.14)/STEP)%3)+3)%3);
  };
  addEventListener("pointerup",release);addEventListener("pointercancel",release);
  show(0);
  movers.push({measure,step});
});

/* ---------- header, and the small door that follows the sections ---------- */
part("header",()=>{
  const btn=one("#menuToggle"),nav=one("#navLinks"),links=all("a",nav),dock=one("#dock"),bar=one("#loadEstimate");
  let openAt=0;
  const isOpen=()=>nav.classList.contains("open");
  const set=(open,focus)=>{nav.classList.toggle("open",open);btn.setAttribute("aria-expanded",String(open));openAt=scrollY;if(focus)btn.focus()};
  btn.addEventListener("click",()=>set(!isOpen()));
  nav.addEventListener("click",e=>{if(e.target.closest("a"))set(false)});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"&&isOpen())set(false,true)});
  document.addEventListener("pointerdown",e=>{if(isOpen()&&!e.target.closest(".navbar"))set(false)});
  document.addEventListener("focusin",e=>{if(isOpen()&&!e.target.closest(".navbar"))set(false)});

  const parts=links.map(a=>one(a.getAttribute("href")));
  const SCENE={laundry:0,fastfood:1,parcel:2};
  let tops=[],line=0,end=0,barH=0,barTop=0,barEnd=0,narrow=false,cur=-2,scene=0,state="";
  function measure(){
    const y=scrollY;tops=parts.map(s=>s?s.getBoundingClientRect().top+y:1e9);
    line=innerHeight*.35;end=document.body.scrollHeight-innerHeight;
    narrow=innerWidth<=900;const l=one(".laundry-grid").getBoundingClientRect();
    barH=narrow?bar.offsetHeight:0;barTop=l.top+y;barEnd=l.bottom+y;
  }
  function step(dt,y,now){
    if(isOpen()&&Math.abs(y-openAt)>24)set(false);
    let c=-1;for(let i=0;i<tops.length;i++)if(tops[i]<=y+line)c=i;
    if(c!==cur){cur=c;links.forEach((a,i)=>{a.classList.toggle("active",i===c);i===c?a.setAttribute("aria-current","true"):a.removeAttribute("aria-current")})}
    const id=c<0?"":parts[c].id;if(id in SCENE)scene=SCENE[id];else if(c<0)scene=Door.index;
    const on=y>tops[0]-90,idle=idleFor(now)>380,atEnd=y>end-260,up=barH&&y+innerHeight>barTop+200&&y<barEnd-innerHeight*.5;
    const s=[on,idle,atEnd,up,scene].join();
    if(s!==state){state=s;
      dock.classList.toggle("is-on",on);dock.classList.toggle("is-idle",idle);dock.classList.toggle("is-end",atEnd);
      dock.dataset.scene=scene;dock.style.setProperty("--lift",up?-barH+"px":"0px")}
    return false;
  }
  document.addEventListener("em:load",()=>requestAnimationFrame(()=>{barH=narrow?bar.offsetHeight:0;state="";wake()}));
  dock.addEventListener("click",()=>{jump=true;scrollTo({top:0,behavior:"instant"});one(".brand").focus({preventScroll:true})});
  movers.push({measure,step});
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
});

/* ---------- laundry: the machine shows what was chosen ---------- */
part("machine",()=>{
  const box=one("#machine"),grid=one(".laundry-grid"),towels=one(".m-towels",box);
  let was={washer:null,dryer:null,temp:null,extra:0,total:0},spin=null;
  document.addEventListener("em:load",e=>{
    const d=e.detail||{},had=was;was={washer:d.washer??null,dryer:d.dryer??null,temp:d.temp||null,extra:d.extra||0,total:d.total||0};
    const any=was.washer!==null||was.dryer!==null;
    grid.classList.toggle("has-load",any);
    const dryNow=was.dryer!==null&&(was.dryer!==had.dryer||was.extra!==had.extra),washNow=was.washer!==null&&(was.washer!==had.washer||was.temp!==had.temp);
    const mode=washNow?"wash":dryNow?"dry":was.washer!==null&&box.classList.contains("is-wash")?"wash":was.dryer!==null?"dry":was.washer!==null?"wash":"";
    box.classList.toggle("is-wash",mode==="wash");box.classList.toggle("is-dry",mode==="dry");
    if(was.temp)box.dataset.temp=was.temp.toLowerCase();else delete box.dataset.temp;
    if(dryNow){if(spin)spin.cancel();spin=play(towels,[{transform:"rotate(-250deg)"},{transform:"rotate(0deg)"}],{duration:1100,easing:"cubic-bezier(.25,.6,.25,1)"})}
    if(was.total&&was.total!==had.total)play(one("#loadEstimate .est-total strong"),[{transform:"translateY(-8px)",opacity:.3},{transform:"none",opacity:1}],{duration:190});
  });
});

/* ---------- menu: a photo for the category, or its name printed large ---------- */
part("menu",()=>{
  const stage=one("#menuStage"),art=one("#menuArt"),word=one("#menuWord"),grid=one("#foodGrid"),bar=one("#menuFilters");
  const pen=document.createElement("canvas").getContext("2d");
  let W=0,H=0,name="",label="",cat=null;
  function fit(){
    const b=one("b",word);if(!b||!W)return;
    pen.font='800 100px "Red Hat Display","Segoe UI",Arial,sans-serif';
    const lines=[...b.children].map(s=>s.textContent),widest=Math.max(...lines.map(t=>pen.measureText(t).width*(1-.06*t.length*.45*100/pen.measureText(t).width)));
    b.style.fontSize=Math.floor(Math.min(W*.86/widest*100,H*.62/lines.length/.84,300))+"px";
  }
  function print(text){
    if(text===label)return;label=text;
    const b=document.createElement("b"),i=document.createElement("i");
    /* long names break into two lines; a long search is cut */
    const words=text.split(" ").reduce((l,w)=>{const p=l[l.length-1];p&&(p+" "+w).length<=6?l[l.length-1]=p+" "+w:l.push(w);return l},[]).slice(0,3);
    words.forEach(w=>{const s=document.createElement("span");s.textContent=w.slice(0,14);b.append(s)});
    i.textContent=(text+" ").repeat(Math.ceil(1500/(text.length+1)));
    word.replaceChildren(i,b);fit();
  }
  document.addEventListener("em:menu",e=>{
    const d=e.detail||{},q=(d.query||"").trim(),chip=one('[aria-pressed="true"]',bar),wide=!!q||d.category==="All";
    grid.classList.toggle("is-wide",wide);
    print(q||(chip?chip.textContent:d.category||""));
    const now=q?"?":d.category;
    if(cat!==null&&now!==cat){
      play(art.firstElementChild||one("b",word),[{transform:art.firstElementChild?"scale(1.06)":"translate3d(0,24px,0)",opacity:0},{transform:"none",opacity:1}],{duration:260});
    }
    cat=now;
  });
  bar.addEventListener("click",e=>{const chip=e.target.closest(".chip")||one('[aria-pressed="true"]',bar);if(!chip)return;
    requestAnimationFrame(()=>{
      const b=bar.getBoundingClientRect(),s=stage.getBoundingClientRect();
      /* phones: bring the picture back under the names when the choice was made from further down */
      if(getComputedStyle(bar).position==="sticky"&&s.top<b.bottom-2)scrollTo({top:scrollY+s.top-b.bottom,behavior:"instant"});
      const on=one('[aria-pressed="true"]',bar);
      if(on&&bar.scrollWidth>bar.clientWidth)bar.scrollTo({left:on.offsetLeft-(bar.clientWidth-on.offsetWidth)/2,behavior:calm()?"auto":"smooth"});
    })});
  movers.push({measure(){W=stage.clientWidth;H=stage.clientHeight;fit()},step(){return false}});
});

/* ---------- parcel route: the parcel comes in with the scroll, then goes where you send it ---------- */
part("route",()=>{
  const route=one("#route"),parcel=one("#routeParcel"),cards=all(".collect-card"),road=one(".road",route);
  const wide=matchMedia("(min-width:901px)"),PATHS={};
  one(".road",route).querySelectorAll("g[data-to]").forEach(g=>PATHS[g.dataset.to]=one("path",g));
  let lines={},fork=0,topY=0,h=1,vh=1,to="telisai",s=0,v=0,goal=0,next=null,chosen=null,ready=false,lastKey="";
  function measure(){
    const y=scrollY,r=route.getBoundingClientRect(),w=r.width;topY=r.top+y;h=r.height;vh=innerHeight;
    const at=el=>{const b=el.getBoundingClientRect();return[b.left-r.left+b.width/2,b.top-r.top+b.height/2]};
    const shop=at(one(".stop-shop i",route)),miri=at(one(".stop-miri i",route));
    cards.forEach(c=>{const k=c.dataset.point,b=c.getBoundingClientRect(),pts=[shop,miri];
      if(wide.matches){const p=PATHS[k],L=p.getTotalLength(),stop=b.left-r.left-parcel.offsetWidth*.42;
        for(let n=1;n<=48;n++){const q=p.getPointAtLength(L*n/48),X=q.x/1000*w;if(X>stop){pts.push([stop,q.y/600*h]);break}pts.push([X,q.y/600*h])}}
      else pts.push([shop[0],b.top-r.top+b.height/2],[b.left-r.left+4,b.top-r.top+b.height/2]);
      const run=[0];for(let n=1;n<pts.length;n++)run.push(run[n-1]+Math.hypot(pts[n][0]-pts[n-1][0],pts[n][1]-pts[n-1][1]));
      lines[k]={pts,run,len:run[run.length-1]}});
    fork=lines.telisai.run[1];
    if(!wide.matches)route.style.setProperty("--end",Math.round(h-lines.keramut.pts[2][1]-parseFloat(getComputedStyle(cards[1],"::before").height||20)/2)+"px");
    if(chosen){to=chosen;s=goal=lines[to].len;next=null}
    ready=true;lastKey="";
  }
  function place(){
    const l=lines[to];let n=1;while(n<l.run.length-1&&l.run[n]<s)n++;
    const a=l.pts[n-1],b=l.pts[n],k=clamp((s-l.run[n-1])/(l.run[n]-l.run[n-1]||1),0,1);
    const x=(a[0]+(b[0]-a[0])*k).toFixed(1),y=(a[1]+(b[1]-a[1])*k).toFixed(1),key=x+"|"+y;
    if(key!==lastKey){lastKey=key;parcel.style.transform=`translate3d(${x}px,${y}px,0)`}
  }
  function step(dt,y){
    if(!ready)return false;
    const seen=y+vh>topY-200&&y<topY+h+200;
    if(!chosen)goal=wide.matches?fork*clamp((y+vh*.92-topY-h*.5)/(vh*.42),0,1):clamp(y+vh*.5-topY-lines.telisai.pts[0][1],0,fork);
    if(!seen&&!chosen||calm()||jump&&!next){s=goal;v=0;place();return false}
    /* critically damped: gathers way, slows down, never runs past. Leaving a branch it turns round at Miri. */
    const w=chosen?6.4:11;let left=dt;
    while(left>0){const q=Math.min(.008,left);left-=q;v+=((goal-s)*w*w-2*w*v)*q;s+=v*q}
    if(next&&s<=fork+6){to=next;next=null;goal=lines[to].len}
    const still=Math.abs(goal-s)<.4&&Math.abs(v)<4&&!next;if(still){s=goal;v=0}
    place();return !still;
  }
  function send(k){
    chosen=k;route.dataset.to=k;
    cards.forEach(c=>c.setAttribute("aria-pressed",String(c.dataset.point===k)));
    if(k!==to&&s>fork+6){next=k;goal=fork}else{to=k;next=null;goal=lines[k].len}
    wake();
  }
  cards.forEach(c=>c.addEventListener("click",()=>send(c.dataset.point)));
  movers.push({measure,step});
});

/* sizes: once now, once when the fonts and pictures are in, and whenever the page changes size */
measureAll();
let queued=0;const again=()=>{cancelAnimationFrame(queued);queued=requestAnimationFrame(measureAll)};
if(window.ResizeObserver){let first=true,w=0,h=0;new ResizeObserver(()=>{const b=document.body;if(!first&&(b.clientWidth!==w||b.scrollHeight!==h)){again()}first=false;w=b.clientWidth;h=b.scrollHeight}).observe(document.body)}
addEventListener("resize",again);addEventListener("load",again);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(again);
document.addEventListener("em:lang",again);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)wake()});
window.emMotion=true;
})();

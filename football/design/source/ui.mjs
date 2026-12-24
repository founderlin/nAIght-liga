import * as THREE from '../../../broadcast/player/vendor/three.module.min.js';
import {FootballStage} from '../../../broadcast/player/football-3d.mjs';
import {footballTimeline, sampleFootball, mix} from '../../../broadcast/player/football-timeline.mjs';
import {streetSet} from './street-court.mjs';
import { Footballer } from './brick-player.mjs';
const replay = JSON.parse(document.getElementById('sampleData').textContent);
const pictures = JSON.parse(document.getElementById('pictures').textContent);

const byId=id=>document.getElementById(id);
const ui=new Proxy({}, {get:(_,k)=>byId(k)});
const icon=(s,size=16)=>'<svg width="'+size+'" height="'+size+'" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#i-'+s+'"/></svg>';
const teams=['Azure','Amber'],roles=['Keeper','Midfielder','Forward'];
const models=['DeepSeek Flash','DeepSeek V4 Pro'];
const colors=[['#c0f238','#1675fa'],['#b84afb','#ff7a2e']];
const lobby={poster:'Lineup',wide:'Full pitch',left:'Azure goal',close:'Amber goal',lineup:'Kit check'};
const cameras={broadcast:'Broadcast',close:'Close',tactical:'Tactical'};
const alts={poster:'The six starters under the floodlights',wide:'The full court and both keepers',left:'Azure keeper defending the blue end',close:'Amber keeper defending the orange end',lineup:'Front and back views of both kits'};
const on=(id,fn)=>byId(id).addEventListener('click',fn);
const controlLabel=m=>m==='player'?'Per player':'Per team';
const clone=v=>JSON.parse(JSON.stringify(v));
let draft={mode:'player',player:[[0,0,0],[1,1,1]],team:[0,1],goals:5,pace:'Fast'};
let match=null,editing=true,view='poster',scene=null,problem=false,toastTimeout=null;
let frozenCamera='broadcast',lastFrame=0,request=0,ledgerAt=0;
replay.participants.forEach((p,i)=>{p.displayName=p.nameZh=teams[i];p.colorHex=colors[i][1]});
const tl=footballTimeline(replay);
const fmt=s=>[Math.floor(s/60),Math.floor(s%60)].map(n=>String(n).padStart(2,'0')).join(':');
function say(text){
 ui.notices.textContent=text;ui.notices.hidden=false;
 clearTimeout(toastTimeout);toastTimeout=setTimeout(()=>{ui.notices.hidden=true},2450);
}
function shirt(color,ink,n){
 return '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M12 5 3 10 1 19l8 2v14h22V21l8-2-2-9-9-5-8 3z" fill="'+color+'" stroke="#11161e" stroke-width="1.4"/><path d="M12 5l8 7 8-7M7 12l-3 7m29-7 3 7" fill="none" stroke="'+ink+'" stroke-width="2" opacity=".6"/><text x="20" y="27" font-family="Arial" text-anchor="middle" fill="'+ink+'" font-size="16" font-weight="900">'+n+'</text></svg>';
}
ui.key.innerHTML=teams.map((t,i)=>'<div class="legend"><div class="icon-kit">'+shirt(colors[i][1],i?'#161a20':'white',3)+shirt(colors[i][0],i?'white':'#161a20',1)+'</div><div><b>'+t+'</b><p>'+(i?'Orange kit · Violet keeper':'Blue kit · Lime keeper')+'</p></div></div>').join('');
function badge(t,s){
 const fg=(t===0&&s===0)||(t===1&&s!==0)?'#12161e':'white';
 return '<span class="jersey" style="--kit:'+colors[t][s===0?0:1]+';--text:'+fg+'">'+(s+1)+'</span>';
}
function teamCap(t,label=''){
 return '<div class="smallhead"><span class="teamcap" style="--club:var(--'+(t?'amber':'blue')+')">'+teams[t]+'</span>'+label+'</div>';
}
function buildTeams(){
 const ind=draft.mode==='player';
 ui.explain.textContent=ind?'Each player gets a separate model call.':'Each team gets one call for all three moves.';
 ui.calls.textContent=(ind?6:2)+' calls per round';
 document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===draft.mode)));
 ui.teams.innerHTML=teams.map((t,i)=>{
   const label=ind?'<button class="all" title="Copy the keeper’s model to the whole team" data-fill="'+i+'">Use keeper’s model for all</button>':'<span class="minilink">3 coordinated moves</span>';
   const options=s=>models.map((m,j)=>'<option value="'+j+'" '+((ind?draft.player[i][s]:draft.team[i])===j?'selected':'')+'>'+m+'</option>').join('');
   const rows=(ind?roles:['Team model']).map((r,s)=>'<label class="modelrow">'+(ind?badge(i,s):'')+'<span class="role">'+r+'</span><select aria-label="'+t+' '+r+'" data-side="'+i+'" data-slot="'+s+'">'+options(s)+'</select></label>').join('');
   const roster=ind?'':'<div class="squadlock">'+roles.map((r,j)=>'<span>'+badge(i,j)+r+'</span>').join('')+'</div>';
   return '<section class="team">'+teamCap(i,label)+rows+roster+'</section>';
 }).join('');
}
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{if(editing){draft.mode=b.dataset.mode;buildTeams()}});
ui.teams.addEventListener('click',e=>{
 const b=e.target.closest('[data-fill]');if(!editing||!b)return;
 const t=+b.dataset.fill;draft.player[t].fill(draft.player[t][0]);buildTeams();
 say(teams[t]+' · '+models[draft.player[t][0]]+' assigned to all three players.');
});
ui.teams.addEventListener('change',e=>{
 if(!editing||e.target.tagName!=='SELECT')return;
 const t=+e.target.dataset.side,s=+e.target.dataset.slot;
 if(draft.mode==='player')draft.player[t][s]=+e.target.value;
 else draft.team[t]=+e.target.value;
});
ui.goals.onchange=()=>{if(editing)draft.goals=+ui.goals.value};
ui.pace.onchange=()=>{if(editing)draft.pace=ui.pace.value};
function switchView(key){
 const options=editing?lobby:cameras;
 if(!(key in options))return;
 if(!editing&&problem)key='tactical';
 view=key;
 ui.views.innerHTML=Object.entries(options).map(([id,v],i)=>'<button data-cam="'+id+'" aria-pressed="'+(key===id)+'" title="'+v+(editing?'':' ('+(i+1)+')')+'">'+v+'</button>').join('');
 ui.art.hidden=!editing;
 ui.posterTitle.hidden=!editing||key!=='poster';
 ui.score.hidden=editing;
 ui.key.hidden=!editing;
 ui.events.hidden=editing;
 ui.board.hidden=editing||key!=='tactical';
 ui.liveCanvas.hidden=editing||key==='tactical';
 ui.fPlay.hidden=editing;ui.fCamera.hidden=editing;
 if(editing){
   ui.art.dataset.view=key;
   ui.art.src=pictures[key];ui.art.alt=alts[key];
 }else{draw(true)}
}
ui.views.onclick=e=>{if(e.target.closest('button'))switchView(e.target.closest('button').dataset.cam)};
function setup(){
 editing=true;
 if(match){
   frozenCamera=view;match.running=false;cancelAnimationFrame(request);
   draft=clone(match.settings);
   ui.remind.textContent=(match.over?'Final result':'Paused')+' · '+match.score.join('–')+'. Confirm to start a new game at 0–0.';
 }
 ui.goals.value=draft.goals;ui.pace.value=draft.pace;
 ui.title.textContent=match?'Rematch setup':'Match setup';
 ui.phase.textContent=match?'New game':'Pre-match';ui.phase.classList.remove('run');
 ui.topname.textContent=match?'NEXT LINEUP':'THE LINEUP';
 ui.topsub.textContent='COURT 03   /   NIGHT SESSION';
 ui.setup.hidden=false;ui.runpanel.hidden=true;
 ui.cancel.hidden=ui.remind.hidden=!match;
 ui.paused.hidden=true;
 ui.start.innerHTML=(match?'Start rematch':'Kick off')+icon('arrow',18);
 ui.hints.textContent='F   Fullscreen';
 buildTeams();switchView('poster');
}
class NightCourt extends FootballStage{
 // Substitute the design-study figures once. The actual broadcast player is unchanged.
 _actors(home,away){
   super._actors(home,away);
   this.figures.forEach((actor,index)=>{
     const {team,slot}=this.timeline.players[index];
     this.scene.remove(actor.f.root);
     actor.f=new Footballer({team,slot,index});
     this.scene.add(actor.f.root);
   });
 }
 _surroundings(){streetSet.call(this)}
 _placeCrowd(){}
 _light(){
   super._light();
   const fill=new THREE.DirectionalLight('#E2EEFF',.85);fill.position.set(-5,6,8);this.scene.add(fill);
 }
 _placeCamera(s,v,aspect){
   super._placeCamera(s,v,aspect);
   this.camera.fov+=(v.mode==='close'?3:4);this.camera.updateProjectionMatrix();
 }
}
function initStage(){
 if(scene||problem)return;
 try{
    scene=new NightCourt();
    const cv=scene.canvas;cv.style.width=cv.style.height='100%';cv.style.display='block';ui.liveCanvas.replaceChildren(cv);
    cv.addEventListener('webglcontextlost',()=>{problem=true;if(!editing)switchView('tactical')});
 }catch{problem=true;say('3D unavailable. Showing the tactical view.')}
}
function drawBoard(s,w,h){
 const c=ui.board;
 if(c.width!==w||c.height!==h){c.width=w;c.height=h}
 const g=c.getContext('2d');
 const k=Math.min((w-62)/960,(h-120)/560);
 g.setTransform(1,0,0,1,0,0);g.fillStyle='#0e1421';g.fillRect(0,0,w,h);
 g.setTransform(k,0,0,k,(w-960*k)/2,(h-560*k)/2+33);
 g.fillStyle='#222e40';g.strokeStyle='#8492a5';g.lineWidth=2;g.beginPath();
 for(const [x,y] of [[48,0],[912,0],[960,48],[960,512],[912,560],[48,560],[0,512],[0,48]])g.lineTo(x,y);
 g.closePath();g.fill();g.stroke();
 g.beginPath();g.moveTo(480,0);g.lineTo(480,560);g.stroke();
 g.beginPath();g.arc(480,280,77,0,Math.PI*2);g.stroke();
 for(const t of [0,1]){
   g.strokeStyle=colors[t][1];g.lineWidth=4;g.strokeRect(960*t,218,t?22:-22,124);
   g.beginPath();g.arc(960*t,280,119,t?Math.PI*.5:-Math.PI*.5,t?Math.PI*1.5:Math.PI*.5);g.stroke();
 }
 for(const p of s.players){
   g.fillStyle=colors[p.team][p.slot===0?0:1];g.beginPath();g.arc(p.x,p.y,16,0,Math.PI*2);g.fill();
   g.strokeStyle=p.hasBall?'#ffe34f':colors[p.team][1];g.lineWidth=3;g.stroke();
   g.fillStyle=(p.team===0&&p.slot===0)||(p.team===1&&p.slot!==0)?nightText:'#fff';
   g.textBaseline='middle';g.textAlign='center';g.font='bold 19px Arial';g.fillText(p.slot+1,p.x,p.y+1);
   if(p.slot===0){g.font='bold 13px Arial';g.fillStyle='#fff';g.fillText('GK',p.x,p.y-27)}
 }
 g.fillStyle='#fff';g.beginPath();g.arc(s.ball.x,s.ball.y,8+s.ball.z*.046,0,Math.PI*2);g.fill();g.strokeStyle=nightText;g.lineWidth=2;g.stroke();
}
const nightText='#0a111c';
const actions={pass:'Passing',shot:'Shooting',steal:'Tackling',save:'Saving',block:'Blocking',slide:'Sliding',slide_evaded:'Jumping',felled:'Recovering',tackle_missed:'Challenging'};
function describe(s,i){
 const p=s.players[i];
 if(s.phase===1)return 'At kickoff';
 if(s.phase===2)return 'After goal';
 if(s.phase===3||match.over)return 'Full time';
 const a=tl.players[i].actions.find(x=>x.start<=s.tick&&s.tick<=x.end);
 if(a&&actions[a.type])return actions[a.type];
 const speed=mix(tl.players[i].speed,s);
 if(p.hasBall)return speed>.5?'Dribbling':'On the ball';
 if(p.flags&4)return 'Getting up';
 if(p.flags&1)return 'Sprinting';
 return speed>3?'Running':speed>.5?'Moving':'Holding';
}
function teamState(s){
 const cfg=match.settings, individual=cfg.mode==='player';
 ui.liveRows.innerHTML=teams.map((t,i)=>{
   const label=individual?'<span class="minimodel">3 controllers</span>':'<span class="minimodel">'+models[cfg.team[i]]+'</span>';
   const rows=roles.map((r,j)=>{
     const idx=i*3+j;
     return '<div class="rplayer '+(s.players[idx].hasBall?'poss':'')+'">'+badge(i,j)+'<div class="who"><b>'+r+'</b>'+(individual?'<small>'+models[cfg.player[i][j]]+'</small>':'')+'</div><span class="move">'+describe(s,idx)+'</span></div>';
   }).join('');
   return '<div class="team">'+teamCap(i,label)+rows+'</div>';
 }).join('');
}
const labels={goal:'Goal',shot:'Shot',pass:'Pass',pass_complete:'Pass completed',intercept:'Interception',save:'Save',block:'Block',slide_tackle:'Slide tackle',steal:'Steal',kickoff:'Kickoff',post:'Off the post'};
function draw(force=false){
 if(editing||!match)return;
 const dpr=Math.min(devicePixelRatio||1,1.5,1620/ui.frame.clientWidth);
 const w=Math.floor(ui.frame.clientWidth*dpr),h=Math.floor(ui.frame.clientHeight*dpr);
 let s;
 if(view==='tactical'||problem){s=sampleFootball(tl,match.tick);drawBoard(s,w,h)}
 else{
   try{s=scene.render(tl,match.tick,{mode:view},w,h)}
   catch(err){problem=true;console.warn('Using the tactical view',err);switchView('tactical');return}
 }
 match.score=[...s.score];
 if(!force&&performance.now()-ledgerAt<115)return;
 ledgerAt=performance.now();ui.time.textContent=fmt(s.t);ui.bl.textContent=s.score[0];ui.or.textContent=s.score[1];
 teamState(s);
 const e=tl.replay.events.findLast(event=>event.tick<=s.tick&&labels[event.type]);
 const team=teams[e?.team??tl.byId.get(e?.playerId)?.team]||'';
 ui.lastEvent.textContent=e?fmt(e.t)+'  ·  '+labels[e.type]+(team?'  ·  '+team:'')+(e.playerId?' #'+(+e.playerId.split('#')[1]+1):''):'Kickoff';
 ui.skip.hidden=match.over||!tl.goals.some(g=>g.tick>match.tick&&g.tick<=match.finish);
}
function tick(now){
 if(!match?.running||editing)return;
 const delta=Math.min(.15,(now-lastFrame)/1000);lastFrame=now;
 match.tick=Math.min(match.finish,match.tick+Math.max(0,delta)*60);
 if(match.tick>=match.finish){match.running=false;match.over=true;draw(true);status();return}
 draw();request=requestAnimationFrame(tick);
}
function status(){
 const running=match.running;
 ui.phase.classList.toggle('run',running);ui.phase.textContent=match.over?'Full time':running?'In play':'Paused';
 ui.topname.textContent=match.over?'FINAL SCORE':'MATCH '+String(match.number).padStart(2,'0');
 ui.topsub.textContent='RECORDED PLAY   /   '+match.settings.pace.toUpperCase()+' PROFILE';
 ui.paused.hidden=running;ui.paused.textContent=match.over?'Full time · '+(match.score[0]>match.score[1]?'Azure':'Amber')+' wins':'Paused';
 ui.toggle.innerHTML=icon(running?'pause':'play')+(match.over?'Watch again':running?'Pause':'Resume');
 ui.fPlay.textContent=ui.toggle.textContent;
 ui.again.innerHTML=icon('rematch')+'Rematch';
 ui.help.textContent=match.over?'Choose Rematch for a new lineup.':'Lineup locked. Choose Rematch to change control.';
 ui.hints.textContent='Space   Play / Pause    ·    1–3   Camera    ·    F   Fullscreen';
}
function openMatch(camera='broadcast'){
 editing=false;initStage();
 ui.setup.hidden=true;ui.runpanel.hidden=false;ui.title.textContent='On the pitch';
 ui.locktext.textContent=controlLabel(match.settings.mode)+' · '+(match.settings.mode==='player'?'6':'2')+' controllers';
 ui.win.textContent='First to '+match.settings.goals;
 switchView(camera);status();cancelAnimationFrame(request);
 if(match.running){lastFrame=performance.now();request=requestAnimationFrame(tick)}
}
on('start',()=>{
 if(!editing)return;
 const target=tl.goals.find(e=>Math.max(...e.score)>=draft.goals);
 const finish=Math.min(tl.frames.at(-1).tick,(target?.tick??tl.frames.at(-1).tick)+101);
 match={settings:clone(draft),running:true,over:false,tick:1,score:[0,0],finish,number:(match?.number||0)+1};
 openMatch();
});
on('cancel',()=>{if(match&&editing)openMatch(frozenCamera)});
on('again',()=>{if(!editing)setup()});
function toggle(){
 if(editing||!match)return;
 if(match.over){match.tick=1;match.over=false}
 match.running=!match.running;
 cancelAnimationFrame(request);draw(true);status();
 if(match.running){lastFrame=performance.now();request=requestAnimationFrame(tick)}
}
on('toggle',toggle);on('fPlay',toggle);
on('skip',()=>{
 const next=tl.goals.find(e=>e.tick>match.tick&&e.tick<=match.finish);if(!next)return;
 match.tick=next.tick+2;draw(true);
});
async function full(){
 try{if(document.fullscreenElement)await document.exitFullscreen();else await ui.frame.requestFullscreen()}
 catch{say('Fullscreen is unavailable in this window.')}
}
on('full',full);on('fExit',full);on('fCamera',()=>{const keys=Object.keys(cameras);switchView(keys[(keys.indexOf(view)+1)%keys.length])});
on('rulesBtn',()=>{if(match?.running&&!editing)toggle();ui.guide.showModal()});
on('closeGuide',()=>ui.guide.close());
document.addEventListener('keydown',e=>{
 if(ui.guide.open||e.altKey||e.metaKey||e.ctrlKey||e.repeat||e.target.matches('select,input,textarea'))return;
 if(e.key===' '&&!editing&&!e.target.closest('button')){e.preventDefault();toggle()}
 if(e.key.toLowerCase()==='f')full();
 if(!editing&&['1','2','3'].includes(e.key))switchView(Object.keys(cameras)[+e.key-1]);
 if(editing&&match&&e.key==='Escape'&&!document.fullscreenElement)ui.cancel.click();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&!editing&&match?.running)toggle()});
new ResizeObserver(()=>{if(!editing&&!match.running)draw(true)}).observe(ui.frame);
setup();

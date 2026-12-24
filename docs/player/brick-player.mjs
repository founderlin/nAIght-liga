/**
 * Original toy-scale football kit study. The forward axis is +z and one unit is one scene metre.
 * Teams and positions own the colours. Headgear can change without touching the match simulation.
 */
import * as T from './vendor/three.module.min.js';

export const kit = [
  { team: 'Azure', main: '#1675FA', light: '#7BEAFF', keeper: '#C0F238', ink: '#F7FBFF', bottoms: '#122344' },
  { team: 'Amber', main: '#FF671C', light: '#FFE4A1', keeper: '#B84AFB', ink: '#151B33', bottoms: '#F2F5FC' },
];

const night = '#121D35';
const yellow = '#FFCE25';
const white = '#F6FAFF';
const paints = new Map();
const geometry = new Map();
function cached(key, make) {
  if (!geometry.has(key)) geometry.set(key, make());
  return geometry.get(key);
}
function plastic(color, gloss = 0.29, metalness = 0.045) {
  const key = [color, gloss, metalness].join();
  if (!paints.has(key)) paints.set(key, new T.MeshStandardMaterial({color, roughness: gloss, metalness}));
  return paints.get(key);
}
function part(parent, geo, paint, x=0, y=0, z=0) {
  const mesh = new T.Mesh(geo, typeof paint === 'string' ? plastic(paint) : paint);
  mesh.position.set(x,y,z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}
function joint(parent,x=0,y=0,z=0) {
  const g = new T.Group();
  g.position.set(x,y,z);
  parent.add(g);
  return g;
}
function rounded(w,h,d,r=0.018,taper=0) {
  return cached(['box',w,h,d,r,taper].join(),()=>{
    const g = new T.BoxGeometry(w,h,d,8,8,8);
    const attr=g.attributes.position, normals=g.attributes.normal;
    const limits = [w,h,d].map(l=>Math.max(.001,l*.5-r));
    const p = new T.Vector3(), q=new T.Vector3(), normal=new T.Vector3();
    for(let i=0;i<attr.count;i++){
      p.fromBufferAttribute(attr,i);
      for(let j=0;j<3;j++){
        const t = p.getComponent(j)/([w,h,d][j]*.5);
        const b = Math.abs(t), sign = Math.sign(t);
        p.setComponent(j,sign*(b<=.25?limits[j]*b*4:limits[j]+r*(b-.25)/.75));
        q.setComponent(j, Math.max(-limits[j],Math.min(limits[j],p.getComponent(j))));
      }
      normal.subVectors(p,q).normalize();
      p.copy(q).addScaledVector(normal,r);
      p.x *= 1-taper*(p.y/h+.5);
      normal.y += normal.x * taper * p.x/h;
      normal.normalize();
      attr.setXYZ(i,p.x,p.y,p.z);
      normals.setXYZ(i,normal.x,normal.y,normal.z);
    }
    return g;
  });
}
function box(p,c,w,h,d,x,y,z,r=.016,taper=0){
  return part(p,rounded(w,h,d,r,taper),c,x,y,z);
}
function cyl(p,c,rt,rb,h,x,y,z,seg=32){
  return part(p,cached(['cyl',rt,rb,h,seg].join(),()=>new T.CylinderGeometry(rt,rb,h,seg)),c,x,y,z);
}
function oval(p,c,x,y,z,a,b,d){
  const m=part(p,cached('sphere',()=>new T.SphereGeometry(1,24,16)),c,x,y,z);
  m.scale.set(a,b,d);
  return m;
}
function profile(p,c,points,y=0){
  const g=cached(['lathe',points].join(),()=>new T.LatheGeometry(points.map(([r,h])=>new T.Vector2(r,h)),48));
  return part(p,g,c,0,y,0);
}
function strut(p,c,a,b,ra,rb){
  const v=new T.Vector3(...a), w=new T.Vector3(...b);
  const d= w.clone().sub(v);
  const m=cyl(p,c,rb,ra,d.length(),0,0,0,24);
  m.position.copy(v.lerp(w,.5));
  m.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),d.normalize());
  return m;
}
function printed(w,h,paint) {
  const c=document.createElement('canvas');c.width=w;c.height=h;
  const ctx=c.getContext('2d');
  paint(ctx,w,h);
  const t=new T.CanvasTexture(c);t.anisotropy=8;t.colorSpace=T.SRGBColorSpace;
  return new T.MeshStandardMaterial({map:t,alphaTest:.25,alphaToCoverage:true,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-3,roughness:.34,metalness:.035});
}
function patch(ctx,color,pts) {
  ctx.beginPath();ctx.moveTo(pts[0][0],pts[0][1]);
  for(const [x,y] of pts.slice(1))ctx.lineTo(x,y);
  ctx.closePath();ctx.fillStyle=color;ctx.fill();
}
function line(ctx,color,width,pts){
  ctx.beginPath();ctx.moveTo(...pts[0]);for(const p of pts.slice(1))ctx.lineTo(...p);
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
}
function printChest(spine,team,slot,back,gk=slot===0,palette){
  const k=palette||kit[team],secondary=gk?k.main:k.light;
  const ink=gk?(team?white:night):k.ink;
  const print=printed(780,610,(ctx,w,h)=>{
    const mid=w*.5;
    ctx.translate(mid,0);
    const accent=gk?k.main:night;
    for(const s of [1,-1]){
      ctx.save();ctx.scale(s,1);
      patch(ctx,accent,[[0,48],[82,0],[296,0],[318,75],[193,83],[110,139],[0,139]]);
      patch(ctx,secondary,[[108,81],[191,23],[300,23],[303,43],[193,45],[113,105]]);
      patch(ctx,night,[[361,263],[384,370],[384,594],[157,594],[197,493],[294,443]]);
      patch(ctx,secondary,[[353,352],[365,383],[312,466],[227,514],[206,569],[187,569],[208,501],[295,449]]);
      line(ctx,accent,14,[[218,386],[271,352],[321,229]]);
      line(ctx,secondary,7,[[230,406],[285,367],[320,283]]);
      if(gk)for(let j=0;j<3;j++){
        const y=157+j*39;
        patch(ctx,k.main,[[185,y],[264,y-23],[264,y-3],[185,y+21]]);
      }
      ctx.restore();
    }
    patch(ctx,night,[[-111,0],[111,0],[65,61],[0,79],[-65,61]]);
    patch(ctx,gk?k.keeper:k.main,[[-56,0],[56,0],[0,26]]);
    ctx.fillStyle=ink;ctx.textAlign='center';ctx.textBaseline='middle';
    if(back){
      ctx.save();ctx.fillStyle=white;ctx.font='900 45px Arial';ctx.fillText(gk?'GK':(k.team|| (team?'AMBER':'AZURE')).toUpperCase(),0,96);ctx.restore();
    }else{
      patch(ctx,white,[[-56,62],[0,33],[56,62],[40,106],[0,126],[-40,106]]);
      patch(ctx,night,[[-37,71],[0,53],[36,71],[0,101]]);
      patch(ctx,secondary,[[-23,71],[0,62],[24,71],[0,84]]);
    }
    ctx.save();ctx.translate(0,back?347:345);ctx.scale(.82,1);
    ctx.font='1000 '+(back?445:367)+'px "Arial Black", "Arial", sans-serif';
    ctx.lineWidth=12;ctx.fillStyle=ink;ctx.strokeStyle=ink;ctx.strokeText(String(slot+1),0,0);ctx.fillText(String(slot+1),0,0);
    ctx.restore();
    ctx.fillStyle=accent;ctx.fillRect(-178,551,356,24);ctx.fillRect(-94,579,188,16);
    ctx.fillStyle=secondary;ctx.fillRect(-73,556,146,11);
  });
  const plate=part(spine,cached('badge',()=>new T.PlaneGeometry(.78,.61)),print,0,.344,back?-.231:.231);
  if(back)plate.rotation.y=Math.PI;
  plate.castShadow=false;
}
function face(p,index,gk=index%3===0,palette){
  const team=Number(index>=3),slot=index%3,k=palette||kit[team];
  const print=printed(768,472,(ctx,w,h)=>{
    ctx.translate(w*.5,0);
    const visor=gk;
    for(const s of [1,-1]){
      ctx.save();ctx.scale(s,1);
      const col=visor?k.main:night;
      if(slot!==1){
        patch(ctx,night,[[0,140],[115,110],[377,79],[377,189],[253,229],[219,273],[88,268],[0,230]]);
        patch(ctx,col,[[25,159],[119,132],[290,110],[254,203],[204,243],[92,247]]);
        patch(ctx,k.light,[[51,171],[232,148],[193,213],[125,226],[75,211]]);
        patch(ctx,white,[[65,171],[152,161],[133,220],[90,212]]);
      }else{
        ctx.fillStyle='#191729';ctx.beginPath();ctx.ellipse(114,192,25,35,0,0,Math.PI*2);ctx.fill();
        ctx.fillStyle=white;ctx.beginPath();ctx.arc(122,179,9,0,Math.PI*2);ctx.fill();
        line(ctx,night,17,[[42,144],[125,113],[163,116]]);
        for(let j=0;j<2;j++)line(ctx,k.main,13,[[165+27*j,236],[135+27*j,276]]);
      }
      ctx.restore();
    }
    ctx.lineCap='round';ctx.strokeStyle='#351E18';ctx.lineWidth=14;
    ctx.beginPath();
    if(index===3||index===1)ctx.moveTo(-56,344),ctx.quadraticCurveTo(0,326,56,344);
    else if(index===0||index===5)ctx.moveTo(-69,315),ctx.quadraticCurveTo(4,369,81,307);
    else ctx.moveTo(-69,334),ctx.quadraticCurveTo(10,351,72,305);
    ctx.stroke();
  });
  const g=cached('face',()=>new T.CylinderGeometry(.316,.316,.436,64,1,true,Math.PI-.5*2.25,2.25));
  const m=part(p,g,print,0,.26,0);
  m.rotation.y=Math.PI;m.castShadow=false;
}
function headpiece(neck,index,gk=index%3===0,palette){
  const team=Number(index>=3),slot=index%3,k=palette||kit[team];
  const c=gk?k.keeper:k.main;
  profile(neck,yellow,[[0,0],[.243,0],[.272,.008],[.306,.039],[.314,.057],[.314,.46],[.31,.483],[.276,.519],[.249,.527],[0,.527]]);
  profile(neck,yellow,[[.15,.526],[.15,.613],[.145,.62],[.112,.62],[.107,.614],[.107,.556],[0,.556]]);
  cyl(neck,'#D69213',.104,.104,.002,0,.556,0);
  face(neck,index,gk,k);
  if(gk){
    // A low impact guard and earmuffs leave the head stud exposed.
    profile(neck,c,[[.31,.359],[.329,.365],[.339,.38],[.339,.47],[.322,.503],[.265,.535],[.152,.535]]);
    cyl(neck,k.main,.34,.343,.026,0,.406,0,48);
    box(neck,k.main,.116,.093,.034,0,.419,.336,.012);
    box(neck,white,.061,.022,.009,0,.418,.357,.004);
    for(const s of [-1,1]){
      const z=team?-.016:.002;
      cyl(neck,night,.109,.109,.07,s*.326,.274,z).rotation.z=Math.PI/2;
      cyl(neck,k.main,.078,.078,.014,s*.366,.274,z).rotation.z=Math.PI/2;
      cyl(neck,c,.044,.044,.017,s*.38,.274,z).rotation.z=Math.PI/2;
    }
    if(team)box(neck,k.main,.085,.112,.094,0,.542,-.224,.022).rotation.x=-.42;
  }else if(slot===1){
    const hair=team?'#6F311B':'#202337';
    if(team){
      profile(neck,hair,[[.306,.368],[.329,.407],[.33,.531],[.246,.604],[.04,.639],[0,.64]]);
      for(let i=0;i<10;i++){const a=i*Math.PI/5;oval(neck,hair,.24*Math.sin(a),.486+.025*Math.sin(3*a),.239*Math.cos(a),.119,.124,.117);}
      oval(neck,hair,0,.57,-.016,.266,.121,.269);
    }else{
      profile(neck,hair,[[.309,.353],[.335,.387],[.339,.49],[.299,.559],[.187,.599],[.02,.63],[0,.63]]);
      const a=oval(neck,hair,-.017,.527,.111,.366,.155,.282);a.rotation.z=.24;
      const b=oval(neck,hair,.145,.591,.051,.205,.125,.233);b.rotation.z=.62;
      for(const s of [1,-1])box(neck,hair,.062,.195,.183,s*.3,.348,-.034,.027);
    }
    cyl(neck,k.main,.33,.328,.043,0,.359,0,48);
  }else{
    const shell=team?night:k.main;
    profile(neck,shell,[[.302,.365],[.342,.37],[.353,.418],[.337,.513],[.283,.573],[.175,.601],[.154,.601]]);
    const crown=team?k.main:k.light;
    for(const s of [1,-1]){
      box(neck,shell,.078,.25,.272,s*.319,.303,-.067,.031);
      const a=box(neck,crown,.052,.069,.317,s*.35,.31,-.089,.025);a.rotation.x=.25;
    }
    if(team){
      const crest=box(neck,k.main,.116,.105,.494,0,.592,-.086,.043);
      crest.rotation.x=.19;
    }else{
      cyl(neck,night,.35,.348,.022,0,.417,0,48);
      box(neck,k.light,.095,.049,.021,0,.45,.345,.009);
    }
  }
}
function clampHand(arm,c,side){
  const palm=joint(arm,side*.144,-.708,.199);
  palm.rotation.y=-side*.33;
  const geo=cached('claw',()=>{
    const ring=new T.Shape();
    const a=-1.04, cut=.64;
    ring.absarc(0,0,.14,a+cut,a+Math.PI*2-cut,false);
    ring.absarc(0,0,.076,a+Math.PI*2-cut,a+cut,true);
    const g=new T.ExtrudeGeometry(ring,{curveSegments:20,steps:1,depth:.106,bevelThickness:.01,bevelSize:.008,bevelSegments:3});
    g.translate(0,0,-.053);g.rotateY(-Math.PI/2);return g;
  });
  part(palm,geo,c);
}
function limb(torso,body,s,team,slot,gk=slot===0,palette) {
  const k=palette||kit[team],main=gk?k.keeper:k.main;
  const shorts=gk?night:k.bottoms;
  const sock=gk?night:team?white:'#1656B1';
  const boot=gk?'#1B293A':team?night:white;
  const hip=joint(body,.207*s,0,0);
  cyl(hip,shorts,.191,.191,.386,0,0,0).rotation.z=Math.PI/2;
  box(hip,shorts,.389,.302,.384,0,-.116,0,.013);
  box(hip,gk?k.main:main,.39,.039,.385,0,-.26,0,.006);
  box(hip,sock,.39,.345,.341,0,-.449,-.02,.012);
  box(hip,gk?main:k.main,.393,.084,.342,0,-.358,-.02,.006);
  box(hip,gk?k.main:k.light,.393,.021,.343,0,-.427,-.02,.004);
  box(hip,boot,.389,.19,.346,0,-.637,-.019,.012);
  box(hip,boot,.39,.141,.493,0,-.679,.054,.016);
  box(hip,gk?main:k.main,.387,.033,.488,0,-.748,.053,.008);
  for(let j=0;j<2;j++){
    box(hip,gk?night:team?'#E5F2FF':'#182647',.235,.011,.02,0,-.602,.19+j*.049,.004);
  }
  for(const y of [-.138,-.48]){
    cyl(hip,'#192236',.105,.105,.011,0,y,y<-.27?-.195:-.197).rotation.x=Math.PI/2;
    cyl(hip,'#0D1526',.082,.082,.014,0,y,y<-.27?-.195:-.197).rotation.x=Math.PI/2;
  }
  const arm=joint(torso,.413*s,.511,0);
  const mid=[s*.119,-.338,.008],wrist=[s*.145,-.528,.104];
  oval(arm,main,0,0,0,.157,.156,.171);
  strut(arm,main,[0,0,0],[s*.092,-.247,.006],.151,.13);
  strut(arm,gk?k.main:night,[s*.059,-.154,.004],[s*.084,-.223,.0055],.149,.141);
  strut(arm,gk?night:k.light,[s*.083,-.221,.0055],[s*.098,-.261,.0065],.143,.139);
  const fore=gk?main:yellow;
  strut(arm,fore,[s*.089,-.234,.006],mid,.126,.124);
  oval(arm,fore,...mid,.124,.124,.124);
  strut(arm,fore,mid,wrist,.126,.104);
  strut(arm,night,[s*.137,-.461,.073],[s*.15,-.54,.109],.122,.117);
  strut(arm,gk?k.main:main,[s*.143,-.482,.082],[s*.147,-.508,.094],.126,.125);
  strut(arm,gk?white:night,wrist,[s*.144,-.648,.164],.069,.065);
  clampHand(arm,gk?white:night,s);
  return {hip,arm};
}
export class Footballer {
  constructor({team,slot,index=team*3+slot,keeper=slot===0,palette}={}){
    this.team=team;this.slot=slot;this.keeper=keeper;
    this.root=new T.Group();
    this.body=joint(this.root,0,.765,0);
    this.spine=joint(this.body,0,.164,0);
    const k=palette||kit[team],gk=keeper;
    box(this.body,gk?night:k.bottoms,.812,.124,.441,0,.11,0,.019);
    box(this.body,night,.115,.084,.033,0,.116,.223,.01);
    box(this.spine,gk?k.keeper:k.main,.865,.686,.46,0,.345,0,.032,.237);
    printChest(this.spine,team,slot,false,gk,k);printChest(this.spine,team,slot,true,gk,k);
    cyl(this.spine,night,.213,.236,.049,0,.689,0);
    this.neck=joint(this.spine,0,.711,0);
    headpiece(this.neck,index,gk,k);
    this.left=limb(this.spine,this.body,1,team,slot,gk,k);
    this.right=limb(this.spine,this.body,-1,team,slot,gk,k);
    this.apply({});
  }
  apply(p){
    // Rigid leg and fixed elbow. Keep the feet above the pitch even at maximum leg swing.
    const pitch=p.pitch??0, tilt=p.roll??0;
    this.body.rotation.set(pitch,0,tilt);
    this.spine.rotation.set((p.lean??.03)*.72,(p.twist??0)*.35,0);
    this.neck.rotation.set((p.headX??0)*.29,p.headY??0,0);
    let height=0;
    for (const [rig,sign,key] of [[this.left,1,'L'],[this.right,-1,'R']]){
      const swing=(p['hip'+key]??0)+.22*(p['knee'+key]??0);
      const angle=T.MathUtils.clamp(swing*T.MathUtils.smoothstep(Math.abs(swing),.025,.16),-1.43,1.05);
      rig.hip.rotation.x=angle;
      rig.arm.rotation.set((p['sh'+key]??0)+.45*((p['el'+key]??-.4)+.4),0,sign*((p['sh'+key+'z']??.2)-.21)*.57);
      const a=angle+pitch;
      const reach=.765*Math.cos(a)+(Math.sin(a)>0?.3:-.193)*Math.sin(a);
      height=Math.max(height,reach*Math.cos(tilt)+.392*Math.abs(Math.sin(tilt)));
    }
    this.body.position.y=T.MathUtils.lerp(height+.003,p.floor??.76,p.floorW??0)+(p.lift??0);
  }
}

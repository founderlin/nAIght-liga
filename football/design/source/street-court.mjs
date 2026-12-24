/** Modular street set for the kit preview. Replaces the spectator stands. */
import * as T from '../../../broadcast/player/vendor/three.module.min.js';
function atlas(w,h,draw){
  const c=document.createElement('canvas');c.width=w;c.height=h;
  draw(c.getContext('2d'),w,h);
  const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;return t;
}
function rand(seed){
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
}
export function streetSet() {
  const s=this.scene, rng=rand(1930);
  const block=new T.BoxGeometry(1,1,1);
  const dark=new T.MeshStandardMaterial({color:'#0B1421',roughness:.6,metalness:.46});
  const surround=new T.Group();s.add(surround);
  const glow=atlas(192,192,(g)=>{
    const grad=g.createRadialGradient(96,96,0,96,96,96);
    for(const [k,a] of [[0,1],[.07,.83],[.18,.43],[.41,.166],[.68,.053],[1,0]])grad.addColorStop(k,'rgba(255,255,255,'+a+')');
    g.fillStyle=grad;g.fillRect(0,0,192,192);
  });
  const beam=atlas(192,384,(g,w,h)=>{
    for(let y=0;y<h;y++){
      const f=y/h;
      const grad=g.createLinearGradient(0,0,w,0);
      for(const x of [0,.15,.25,.35,.5,.65,.75,.85,1]){
        const mu=(x-.5)/(.061+.33*f);
        const a=Math.exp(-2.4*mu*mu)*Math.pow(1-f,1.7);
        grad.addColorStop(x,'rgba(255,255,255,'+a+')');
      }
      g.fillStyle=grad;g.fillRect(0,y,w,1);
    }
  });
  const lit=c=>new T.MeshBasicMaterial({color:c,toneMapped:false,fog:false});
  const box=(x,y,z,w,h,d,mat)=>{
    const m=new T.Mesh(block,mat);m.position.set(x,y,z);m.scale.set(w,h,d);surround.add(m);return m;
  };
  function bloom(x,y,z,c,w,h,a=1){
    const m=new T.Sprite(new T.SpriteMaterial({map:glow,color:c,transparent:true,opacity:a,depthWrite:false,blending:T.AdditiveBlending,toneMapped:false,fog:false}));
    m.scale.set(w,h,1);m.position.set(x,y,z);surround.add(m);return m;
  }
  function shaft(x,y,z,c,width,length,angle){
    const m=new T.Mesh(new T.PlaneGeometry(width,length),new T.MeshBasicMaterial({color:c,map:beam,transparent:true,opacity:.32,toneMapped:false,fog:false,depthWrite:false,side:T.DoubleSide,blending:T.AdditiveBlending}));
    m.position.set(x+Math.sin(angle)*length*.5,y-Math.cos(angle)*length*.5,z+.06);m.rotation.z=angle;surround.add(m);
    return m;
  }
  const winTexture=atlas(288,640,(g,w,h)=>{
    g.fillStyle='#0C1427';g.fillRect(0,0,w,h);
    for(let row=0;row<35;row++)for(let i=0;i<11;i++){
      g.fillStyle=rng()<.84?'#162235':rng()<.5?'#3F657B':rng()<.5?'#F0B68D':'#788999';
      g.fillRect(8+25*i,7+18*row,12,6);
    }
  });
  const windowMat=new T.MeshBasicMaterial({map:winTexture,toneMapped:false,fog:false});
  for(let i=-11;i<12;i++){
    const h=9+13*rng();
    const x=i*6.4,z=-28-rng()*14;
    box(x,h*.5-3,z,6.3,h,5.5,windowMat);
    if(rng()<.46){
      box(x,h-2.83,z,2,.55,1.7,dark);
      box(x+.7,h-2,z,.052,2.1,.052,dark);
      bloom(x+.7,h-1,z+.08,'#FF675A',.5,.45,.94);
    }
  }
  const wall=atlas(1024,256,(g,w,h)=>{
    g.fillStyle='#121D30';g.fillRect(0,0,w,h);
    for(let i=0;i<30;i++)for(let j=-1;j<12;j++){
      g.fillStyle=rng()<.5?'#1B2539':'#192438';g.fillRect(92*j+46*(i%2),i*9,89,7);
    }
    g.fillStyle='#233046';g.font='1000 italic 131px Arial';g.textBaseline='middle';g.textAlign='center';
    g.fillText('CAGE   /   03',w/2,h*.58);
  });
  const wallM=new T.MeshBasicMaterial({map:wall,toneMapped:false});
  for(let i=-2;i<3;i++)box(i*16,1.91,-18,15.9,3.86,1,wallM);
  for(const sign of [-1,1]){
    const color=sign<0?'#3099FF':'#FF6328';
    const white=sign<0?'#C7F4FF':'#FFE4C6';
    const edgeMat=lit(color), tubeMat=lit(white);
    box(sign*26,2,0,1,4,44,wallM);
    box(sign*12,4.73,-17.08,23.9,.12,.16,dark);
    for(const x of [3,8.8,14.6,20.4]){
      box(sign*x,3.45,-16.86,5.42,.18,.23,dark);
      box(sign*x,3.45,-16.72,5.16,.061,.081,edgeMat);
      bloom(sign*x,3.45,-16.52,color,9,1.29,.86);
      box(sign*x,3.45,-16.65,4.97,.018,.021,tubeMat);
    }
    for(const x of [3.3,14.4,22.7]){
      const h=x>10?7.66:6.55;
      const pos=sign*x;
      box(pos,h*.5,-15.13,.121,h,.121,dark);
      box(pos,h+.04,-15.04,2.77,.61,.22,dark);
      for(let i=0;i<5;i++){
        const at=pos+(i-2)*.501;
        box(at,h,-14.9,.429,.29,.07,tubeMat);
        bloom(at,h,-14.73,white,1.08,1.04,.99);
      }
      bloom(pos,h,-14.6,color,7.2,4.85,.63);
      bloom(pos,h,-14.5,white,6.6,.23,.78);
      shaft(pos,h-.05,-14.98,color,9.2,11,-sign*.21);
    }
    for(const z of [-10.5,-6.2,6.2,10.5]){
      const x=sign*22;
      box(x,3.1,z,.19,6.2,.19,dark);
      box(x-sign*.098,2.82,z,.067,4.28,.078,edgeMat);
      box(x-sign*.15,2.82,z,.014,4.04,.02,tubeMat);
      bloom(x-sign*.22,2.8,z,color,1.75,8,.58);
      box(x,6.18,z,.5,.5,1.9,dark);
      box(x-sign*.27,6.18,z,.06,.31,1.71,tubeMat);
      bloom(x-sign*.3,6.18,z,white,2.43,2.88,.57);
    }
    for(const z of [-6.75,6.75]){
      box(sign*19.917,1.118,z,.058,.061,7.39,edgeMat);
      box(sign*19.886,1.128,z,.022,.022,7.35,tubeMat);
      for(let k=-1;k<=1;k++)bloom(sign*19.85,1.12,z+k*2.2,color,2.95,.67,.53);
      const p=new T.PointLight(color,18.8,8,1.77);p.position.set(sign*19.15,1.56,z);surround.add(p);
    }
    for(const seg of [3.3,9.55,15.8]){
      box(sign*seg,1.093,-11.55,5.92,.052,.05,edgeMat);
      box(sign*seg,1.112,-11.524,5.84,.018,.02,tubeMat);
      bloom(sign*seg,1.087,-11.4,color,9.7,.67,.62);
    }
    const rim=new T.DirectionalLight(color,1.19);rim.position.set(sign*7,4.3,-6.5);surround.add(rim);
    const flood=new T.SpotLight(white,610,42,.56,.8,1.82);flood.position.set(sign*9,12,-5.4);
    flood.target.position.set(sign*10.4,0,-.2);surround.add(flood,flood.target);
    const fill=new T.PointLight(color,49,11.8,1.74);fill.position.set(sign*9,2,-10.2);surround.add(fill);
    
    for(let j=0;j<3;j++){
      const lx=sign*(12.96+j*.46);
      const neon=box(lx,2.12,-16.5,.135,1.28,.075,edgeMat);
      neon.rotation.z=-sign*.58;bloom(lx,2.12,-16.3,color,1.8,3.59,.35);
    }
  }
  box(0,4.73,-17.13,48,.24,.27,dark);
  for (let i=-3;i<4;i++)box(i*7.2,2.38,-17.13,.17,4.77,.17,dark);
}

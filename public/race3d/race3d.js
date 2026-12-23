// 沙田赛日 · 3D 比赛画面（v3 样片标准接入版）
// 服务器/游戏逻辑仍是唯一结算权威；本模块只是表现层：
// 输入 horses + order（名次）+ process（共享比赛进程曲线）+ durationMs：
// 马匹位置全程由 process 驱动，与 2D 动画同一数据源、排位先后完全一致；
// 终点名次严格等于 order。WebGL/加载失败时抛错，调用方回退 2D 动画。
// 步态：左领跑四拍落蹄（右后→左后→右前→左前）、悬空相四肢收拢、
// 支撑蹄贴地匀速后移零滑步、相位由已跑距离推进。
// 号布：黑布黄字贴肋部两侧、鞍压布上、肚带环腹、号码靠后避开骑师腿。
// 相对路径导入（不用 importmap：iOS Safari <16.4 不支持 importmap，
// 旧版会整模块加载失败、每场静默回退 2D —— 2026-12-23 手机无 3D 根因之一）
import * as THREE from './vendor/three.module.js?v=20261223b';
import { GLTFLoader } from './vendor/addons/loaders/GLTFLoader.js?v=20261223b';
import { clone as skeletonClone } from './vendor/addons/utils/SkeletonUtils.js?v=20261223b';
import { makeRaceProcess, processPosition, processSpeed, hashSeed } from './race-process.js?v=20261223c';
export const RACE3D_VERSION='20261223c'; // real-race-process-20261223c

const START_X = -66, STRIDE = 5.35;
const TINTS = [0x9a6a42,0x7c4f2e,0x5f3d26,0x4a3423,0xa97a4e,0x6e452a,0x8a5a34,0x3c2a1c];

let assetsPromise = null, assets = null;
const progressListeners = new Set();
export function race3DReady(){ return !!assets; }
export function onRace3DProgress(fn){ progressListeners.add(fn); return ()=>progressListeners.delete(fn); }
function emitProgress(p){ for(const fn of progressListeners) try{ fn(p); }catch(_){} }
export function preloadRace3D(onProgress){
  if(onProgress) progressListeners.add(onProgress);
  if(assets){ if(onProgress)onProgress(1); return Promise.resolve(assets); }
  if(!assetsPromise){
    assetsPromise = (async()=>{
      if(!window.WebGLRenderingContext) throw new Error('设备不支持 WebGL');
      const test = document.createElement('canvas');
      const tctx = test.getContext('webgl2') || test.getContext('webgl');
      if(!tctx) throw new Error('设备不支持 WebGL');
      // 释放测试 context：iOS 对同时存在的 WebGL context 数量有限，不释放会挤占正式渲染
      const lose = tctx.getExtension && tctx.getExtension('WEBGL_lose_context');
      if(lose) lose.loseContext();
      const loader = new GLTFLoader();
      // 已知解压后字节数（gzip 传输时 content-length 是压缩值，不能直接算进度）
      const EXPECTED = { track:363851, horse:3075232 };
      const got = { track:0, horse:0 };
      const report = ()=>emitProgress(Math.min(0.99,
        (got.track+got.horse)/(EXPECTED.track+EXPECTED.horse)));
      const fetchGlb = async (url, key)=>{
        const r = await fetch(url);
        if(!r.ok) throw new Error('3D 资源加载失败 HTTP '+r.status);
        let text;
        if(r.body && r.body.getReader){
          const reader = r.body.getReader(), dec = new TextDecoder();
          let out='';
          for(;;){
            const {done, value} = await reader.read();
            if(done) break;
            got[key]+=value.length; report();
            out += dec.decode(value, {stream:true});
          }
          text = out + dec.decode();
        }else{
          text = await r.text(); got[key]=EXPECTED[key]; report();
        }
        const b64 = text.replace(/\s/g,'');
        const bin = atob(b64), buf = new Uint8Array(bin.length);
        for(let i=0;i<bin.length;i++) buf[i]=bin.charCodeAt(i);
        return loader.parseAsync(buf.buffer, '');
      };
      let lastErr=null;
      for(let attempt=1; attempt<=2; attempt++){   // 失败自动重试一次
        try{
          got.track=0; got.horse=0; report();
          const [trackG, horseG] = await Promise.all([
            fetchGlb('/race3d/assets/track.glb.b64?v=20261223b','track'),
            fetchGlb('/race3d/assets/horse-real.glb.b64?v=20261223b','horse'),
          ]);
          assets = {trackG, horseG};
          emitProgress(1);
          return assets;
        }catch(e){ lastErr=e; if(attempt<2) await new Promise(r=>setTimeout(r,800)); }
      }
      throw lastErr;
    })().catch(e=>{ assetsPromise=null; throw e; });
  }
  return assetsPromise;
}

const LEG_DEF = [
  {key:'RH', upr:'rearUprR',  lwr:'rearLwrR',  distal:['rearHorselinkR','rearLegR_04','rearLegR_05','rearFootR','rearToeR'],
   anchor:[-0.19,1.25,-0.65], mid:[-0.24,0.86,-0.50], toe:[-0.32,0.01,-0.59], off:0.00, stance:0.23, A:0.60, lift:0.50, front:false},
  {key:'LH', upr:'rearUprL',  lwr:'rearLwrL',  distal:['rearHorselinkL','rearLegL_04','rearLegL_05','rearFootL','rearToeL'],
   anchor:[ 0.19,1.25,-0.65], mid:[ 0.24,0.86,-0.50], toe:[ 0.32,0.01,-0.59], off:0.09, stance:0.23, A:0.60, lift:0.50, front:false},
  {key:'RF', upr:'frontUprR', lwr:'frontLwrR', distal:['frontLegR_04','frontHorselinkR','frontLegR_06','frontFootR','frontToeR'],
   anchor:[-0.19,1.21, 0.57], mid:[-0.19,0.86, 0.48], toe:[-0.22,0.01, 0.60], off:0.42, stance:0.21, A:0.57, lift:0.44, front:true},
  {key:'LF', upr:'frontUprL', lwr:'frontLwrL', distal:['frontLegL_04','frontHorselinkL','frontLegL_06','frontFootL','frontToeL'],
   anchor:[ 0.19,1.21, 0.57], mid:[ 0.19,0.86, 0.48], toe:[ 0.22,0.01, 0.60], off:0.51, stance:0.21, A:0.57, lift:0.44, front:true},
];
for(const L of LEG_DEF){
  const seg=(a,b)=>Math.hypot(b[1]-a[1], b[2]-a[2]);
  const ang=(a,b)=>Math.atan2(b[2]-a[2], -(b[1]-a[1]));
  L.L1=seg(L.anchor,L.mid); L.L2=seg(L.mid,L.toe);
  L.a1rest=ang(L.anchor,L.mid); L.a2rest=ang(L.mid,L.toe);
}
function keyLerp(phi, keys){
  phi=((phi%1)+1)%1;
  for(let i=0;i<keys.length-1;i++){
    const [p0,v0]=keys[i], [p1,v1]=keys[i+1];
    if(phi>=p0 && phi<=p1){
      const f=(phi-p0)/(p1-p0), s=0.5-0.5*Math.cos(f*Math.PI);
      return v0+(v1-v0)*s;
    }
  }
  return keys[0][1];
}
const PITCH_KEYS=[[0,4.5],[0.18,2.0],[0.35,-1.0],[0.52,-4.5],[0.68,-2.0],[0.82,1.5],[1,4.5]];
const BOB_KEYS  =[[0,-0.05],[0.20,0.0],[0.38,0.03],[0.55,-0.06],[0.72,0.02],[0.88,0.07],[1,-0.05]];
const NECK_KEYS =[[0,0],[0.30,6],[0.55,11],[0.75,6],[0.90,-1],[1,0]];
const smooth=(a,b,x)=>{ const t=THREE.MathUtils.clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const rand=(seed)=>{ const x=Math.sin(seed)*43758.5453; return x-Math.floor(x); };
const cssHex=(c)=> typeof c==='string' ? c : '#'+c.toString(16).padStart(6,'0');
const toHex=(c)=> typeof c==='string' ? parseInt(c.replace('#',''),16) : c;

function grassTexture(){
  const c=document.createElement('canvas'); c.width=c.height=256;
  const x=c.getContext('2d');
  x.fillStyle='#234a24'; x.fillRect(0,0,256,256);
  for(let i=0;i<9000;i++){
    const g=70+rand(i*3.7)*90|0;
    x.strokeStyle=`rgba(${g*0.45|0},${g},${g*0.4|0},0.55)`;
    const px=rand(i*1.3)*256, py=rand(i*2.9)*256;
    x.beginPath(); x.moveTo(px,py); x.lineTo(px+(rand(i)-0.5)*3, py-2-rand(i*5)*4); x.stroke();
  }
  const t=new THREE.CanvasTexture(c);
  t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(60,10);
  t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4;
  return t;
}
function numberTexture(num, flip){
  const c=document.createElement('canvas'); c.width=320; c.height=256;
  const x=c.getContext('2d');
  x.fillStyle='#111318'; x.fillRect(0,0,320,256);
  x.strokeStyle='rgba(255,212,0,.35)'; x.lineWidth=6; x.strokeRect(10,10,300,236);
  x.fillStyle='#ffd400'; x.font='900 150px system-ui,sans-serif';
  x.textAlign='center'; x.textBaseline='middle';
  x.fillText(String(num), flip?218:102, 140);
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4;
  if(flip){ t.wrapS=THREE.RepeatWrapping; t.repeat.x=-1; }
  return t;
}
function limb(a,b,r,mat){
  const A=new THREE.Vector3(...a), B=new THREE.Vector3(...b);
  const d=B.clone().sub(A), len=d.length();
  const m=new THREE.Mesh(new THREE.CapsuleGeometry(r,len,4,10),mat);
  m.position.copy(A).addScaledVector(d,0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0), d.normalize());
  m.castShadow=true;
  return m;
}
function buildTack(horse){
  const i=horse.no-1;
  const g=new THREE.Group();
  const silk=new THREE.MeshStandardMaterial({color:toHex(horse.silk[0]),roughness:0.75});
  const capM=new THREE.MeshStandardMaterial({color:toHex(horse.silk[1]),roughness:0.7});
  const skin=new THREE.MeshStandardMaterial({color:0xd9a37e,roughness:0.65});
  const white=new THREE.MeshStandardMaterial({color:0xf4f4f0,roughness:0.85});
  const leather=new THREE.MeshStandardMaterial({color:0x4a2c17,roughness:0.55});
  const dark=new THREE.MeshStandardMaterial({color:0x1a1c20,roughness:0.6});
  const clothBg=0x111318;
  for(const s of [1,-1]){
    const geo=new THREE.PlaneGeometry(0.62,0.47,10,6);
    const pos=geo.attributes.position;
    for(let k=0;k<pos.count;k++){
      const px=pos.getX(k), py=pos.getY(k);
      const drop=(0.25-py)/0.50;
      pos.setZ(k, s*(0.295+0.115*Math.pow(drop,0.8)) - s*0.055*Math.pow(Math.abs(px)/0.33,2));
    }
    geo.computeVertexNormals();
    const cloth=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({
      map:numberTexture(horse.no,s<0),roughness:0.9,side:THREE.DoubleSide}));
    cloth.position.set(-0.11,-0.215,0); cloth.castShadow=true; g.add(cloth);
  }
  const pad=new THREE.Mesh(new THREE.BoxGeometry(0.68,0.035,0.60),
    new THREE.MeshStandardMaterial({color:clothBg,roughness:0.9}));
  pad.position.set(-0.06,0.015,0); pad.castShadow=true; g.add(pad);
  const seat=new THREE.Mesh(new THREE.SphereGeometry(0.30,20,14),leather);
  seat.scale.set(0.85,0.30,0.72); seat.position.set(-0.02,0.075,0); seat.castShadow=true; g.add(seat);
  const pommel=new THREE.Mesh(new THREE.SphereGeometry(0.09,14,10),leather);
  pommel.scale.set(1,0.8,1.5); pommel.position.set(0.20,0.10,0); g.add(pommel);
  const cantle=new THREE.Mesh(new THREE.SphereGeometry(0.10,14,10),leather);
  cantle.scale.set(0.8,1.0,1.6); cantle.position.set(-0.24,0.11,0); g.add(cantle);
  for(const s of [1,-1]){
    const flap=new THREE.Mesh(new THREE.BoxGeometry(0.34,0.30,0.025),leather);
    flap.position.set(0.10,-0.10,s*0.34); flap.rotation.x=s*0.22; flap.castShadow=true; g.add(flap);
    const strap=new THREE.Mesh(new THREE.BoxGeometry(0.02,0.34,0.012),dark);
    strap.position.set(0.02,-0.24,s*0.40); strap.rotation.x=s*0.10; g.add(strap);
    const iron=new THREE.Mesh(new THREE.TorusGeometry(0.055,0.011,8,18),
      new THREE.MeshStandardMaterial({color:0xb9c2cc,roughness:0.35,metalness:0.8}));
    iron.position.set(0.02,-0.43,s*0.42); iron.rotation.y=Math.PI/2; g.add(iron);
  }
  const girth=new THREE.Mesh(new THREE.TorusGeometry(0.38,0.024,10,36),dark);
  girth.rotation.y=Math.PI/2; girth.scale.set(0.94,0.80,1);
  girth.position.set(0.10,-0.24,0); girth.castShadow=true; g.add(girth);
  const jockey=new THREE.Group();
  jockey.add(limb([-0.16,0.36,0],[0.30,0.52,0],0.115,silk));
  const hipsM=new THREE.Mesh(new THREE.SphereGeometry(0.125,16,12),white);
  hipsM.scale.set(1.1,0.85,1.15); hipsM.position.set(-0.18,0.34,0); hipsM.castShadow=true; jockey.add(hipsM);
  const head=new THREE.Mesh(new THREE.SphereGeometry(0.105,18,14),skin);
  head.position.set(0.44,0.58,0); head.castShadow=true; jockey.add(head);
  const cap=new THREE.Mesh(new THREE.SphereGeometry(0.115,18,12,0,Math.PI*2,0,Math.PI*0.55),capM);
  cap.position.set(0.435,0.595,0); cap.rotation.z=-0.35; jockey.add(cap);
  const peak=new THREE.Mesh(new THREE.BoxGeometry(0.13,0.015,0.11),capM);
  peak.position.set(0.55,0.59,0); peak.rotation.z=-0.18; jockey.add(peak);
  for(const s of [1,-1]){
    jockey.add(limb([-0.16,0.32,s*0.10],[0.20,0.10,s*0.32],0.075,white));
    jockey.add(limb([0.20,0.10,s*0.32],[0.04,-0.38,s*0.42],0.055,dark));
    jockey.add(limb([0.28,0.50,s*0.13],[0.42,0.28,s*0.24],0.055,silk));
    jockey.add(limb([0.42,0.28,s*0.24],[0.60,0.15,s*0.15],0.045,skin));
    const hand=new THREE.Mesh(new THREE.SphereGeometry(0.05,12,10),skin);
    hand.position.set(0.62,0.14,s*0.14); jockey.add(hand);
  }
  g.add(jockey);
  return {group:g, jockey};
}
// 位置来自共享比赛进程 process（race-process.js）：归一化位置 0..1
// 映射到赛道视觉长度；2D 动画读同一条曲线，排位先后全程一致。
const FINISH_DIST = 133.5; // 冠军冲线时的视觉距离（米），与赛道终点柱对齐
function hoofTarget(L, phi){
  const p=((phi-L.off)%1+1)%1;
  if(p<L.stance){
    const u=p/L.stance;
    return {dz:L.A*(1-2*u), y:0.02, fold:0, stance:true, u};
  }
  const u=(p-L.stance)/(1-L.stance);
  const ease=u*u*(3-2*u);
  const y=0.02+L.lift*Math.pow(Math.sin(Math.PI*Math.pow(u,0.78)),0.9);
  return {dz:-L.A+2*L.A*ease, y, fold:Math.sin(Math.PI*u), stance:false, u};
}
function poseGallop(h, phi, g){
  const B=h.bones;
  const pitch=keyLerp(phi,PITCH_KEYS)*Math.PI/180*g;
  const bob=keyLerp(phi,BOB_KEYS)*g;
  const neck=keyLerp(phi,NECK_KEYS)*Math.PI/180*g;
  B['hips'].position.y=h.hipsRestY+bob;
  const spinePitch=-pitch;
  B['hips'].rotation.x=spinePitch*0.45;
  B['spine2'].rotation.x=spinePitch*0.14;
  B['spine_03'].rotation.x=spinePitch*0.14;
  B['spine_04'].rotation.x=spinePitch*0.13;
  B['spine_05'].rotation.x=spinePitch*0.07;
  B['chest'].rotation.x=spinePitch*0.07;
  const nw=[['neck_01',0.30],['neck_02',0.22],['neck1',0.18],['neck_04',0.14],['neck2',0.10],['neck_06',0.06]];
  for(const [n,w] of nw) B[n].rotation.x=neck*w;
  B['head'].rotation.x=-neck*0.55;
  const tailBase=(0.48+0.14*Math.sin(2*Math.PI*(phi-0.18)))*g;
  const tailNames=['tail_01','tail1','tail_03','tail2','tail3','tail_06','tail4','tail_08','tail_09'];
  tailNames.forEach((n,k)=>{
    B[n].rotation.x=tailBase*(k===0?1:0.35)+0.05*Math.sin(2*Math.PI*(phi-0.18-k*0.05))*g;
    B[n].rotation.y=0.05*Math.sin(2*Math.PI*(phi-k*0.06))*g;
  });
  for(const leg of h.legs){
    const L=leg.def;
    const t=hoofTarget(L,phi);
    const anchorY=L.anchor[1]+bob+(L.front? pitch*0.55 : -pitch*0.60);
    const dz=t.dz*g, ty=0.02+(t.y-0.02)*g - 0.22*t.fold*g;
    const dy=Math.max(0.25, anchorY-Math.max(0.02,ty));
    let D=Math.hypot(dz,dy);
    const Dmax=(L.L1+L.L2)*0.995;
    const sc=D>Dmax?Dmax/D:1;
    const ddz=dz*sc, ddy=dy*sc; D=Math.hypot(ddz,ddy);
    const aT=Math.atan2(ddz,ddy);
    const cosA=THREE.MathUtils.clamp((L.L1*L.L1+D*D-L.L2*L.L2)/(2*L.L1*D),-1,1);
    const a1=aT+(L.front?-1:1)*Math.acos(cosA);
    const kneeZ=L.L1*Math.sin(a1), kneeY=L.L1*Math.cos(a1);
    const a2=Math.atan2(ddz-kneeZ, ddy-kneeY);
    const parentPitch=L.front?spinePitch:spinePitch*0.45;
    const thUpr=-(a1-L.a1rest)-parentPitch;
    const thLwr=-(a2-L.a2rest)-parentPitch-thUpr;
    B[L.upr].rotation.x=thUpr*g;
    B[L.lwr].rotation.x=thLwr*g;
    const f=t.fold*g;
    if(L.front){
      B[L.distal[0]].rotation.x= 0.60*f;
      B[L.distal[1]].rotation.x= 0.38*f + (t.stance?0.14*Math.sin(Math.PI*t.u)*g:0);
      B[L.distal[2]].rotation.x=-0.30*f;
      B[L.distal[3]].rotation.x=-0.25*f - (t.stance?0.10*Math.sin(Math.PI*t.u)*g:0);
      B[L.distal[4]].rotation.x=-0.15*f;
    }else{
      B[L.distal[0]].rotation.x=-0.55*f;
      B[L.distal[1]].rotation.x=-0.30*f;
      B[L.distal[2]].rotation.x= 0.15*f;
      B[L.distal[3]].rotation.x= 0.40*f + (t.stance?0.12*Math.sin(Math.PI*t.u)*g:0);
      B[L.distal[4]].rotation.x= 0.10*f;
    }
  }
  return {pitch,bob};
}

let current = null;
export function stopRace3D(){ if(current) current.stop(); }

// 在 container 内播放一场 3D 比赛。order 为名次数组（马号）。
// 返回 controller {skip, stop}；加载/WebGL 失败时 reject，调用方回退 2D。
export async function playRace3D(container, opts){
  stopRace3D();
  const {horses:horseDefs, order, durationMs=7000, onTick, onDone, onProgress, reducedMotion=false} = opts;
  const process = (opts.process && opts.process.positions) ? opts.process
    : makeRaceProcess({horses:horseDefs, order,
        seed:hashSeed(order.join('-'), horseDefs.map(h=>h.name).join('|')), dist:opts.dist||1400});
  window.__race3dProcess = process;
  container.innerHTML='';
  container.style.position='relative';
  const loading=document.createElement('div');
  loading.textContent='🏇 3D 赛场加载中…… 0%';
  loading.style.cssText='position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#cfe2f5;background:#0a1626;border-radius:14px;font-size:16px;z-index:3';
  container.appendChild(loading);
  let trackG, horseG;
  const offProg = onRace3DProgress(p=>{
    const pct=Math.round(p*100);
    loading.textContent='🏇 3D 赛场加载中…… '+pct+'%';
    if(onProgress) onProgress(p);
  });
  try{ ({trackG, horseG} = await preloadRace3D()); }
  catch(e){ offProg(); container.innerHTML=''; throw e; }
  offProg();

  const W = container.clientWidth || 920;
  const H = Math.round(W*430/920);
  // 移动端降档而非回退 2D：低端机降 DPR/关阴影/关抗锯齿。
  // preserveDrawingBuffer 在移动 GPU 上代价大且无必要，去掉。
  const lowEnd = (navigator.hardwareConcurrency||8)<=4 || (navigator.deviceMemory||8)<=4;
  const renderer = new THREE.WebGLRenderer({antialias:!lowEnd});
  renderer.setPixelRatio(Math.min(devicePixelRatio||1, W<640?(lowEnd?1.25:1.5):2));
  renderer.setSize(W,H);
  renderer.domElement.style.cssText='width:100%;height:auto;display:block;border-radius:14px;background:#0a1626';
  renderer.shadowMap.enabled=!lowEnd;
  renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.25;
  container.appendChild(renderer.domElement);
  const rankEl=document.createElement('div');
  rankEl.style.cssText='position:absolute;right:10px;top:10px;z-index:2;background:rgba(4,18,26,.62);border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:7px 11px;font-size:13px;line-height:1.65;color:#eaf2f8;pointer-events:none';
  container.appendChild(rankEl);
  loading.remove();

  const scene=new THREE.Scene();
  scene.background=new THREE.Color(0x0a1626);
  scene.fog=new THREE.Fog(0x0a1626,95,270);
  const camera=new THREE.PerspectiveCamera(42,W/H,0.1,600);
  scene.add(new THREE.HemisphereLight(0xa8ccec,0x24351f,1.0));
  const moon=new THREE.DirectionalLight(0xe8f0ff,2.1);
  moon.position.set(-40,70,55); moon.castShadow=true;
  const shadowSize = W<640?1024:2048;
  moon.shadow.mapSize.set(shadowSize,shadowSize);
  moon.shadow.camera.left=-70; moon.shadow.camera.right=70;
  moon.shadow.camera.top=45; moon.shadow.camera.bottom=-45;
  moon.shadow.camera.far=220; moon.shadow.bias=-0.0004;
  scene.add(moon,moon.target);
  const fill=new THREE.DirectionalLight(0xfff2d8,0.7);
  fill.position.set(60,35,-40); scene.add(fill);
  {
    const n=500,pos=new Float32Array(n*3);
    for(let i=0;i<n;i++){ pos[i*3]=(rand(i*1.7)-0.5)*520; pos[i*3+1]=45+rand(i*2.3)*90; pos[i*3+2]=-60-rand(i*3.1)*180; }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    scene.add(new THREE.Points(g,new THREE.PointsMaterial({color:0xcfe4ff,size:0.55,fog:false})));
    const ground=new THREE.Mesh(new THREE.PlaneGeometry(340,46),
      new THREE.MeshStandardMaterial({map:grassTexture(),roughness:1,metalness:0}));
    ground.rotation.x=-Math.PI/2; ground.position.set(-5,0.02,0);
    ground.receiveShadow=true; scene.add(ground);
    for(const z of [-13.5,13.5]){
      const strip=new THREE.Mesh(new THREE.PlaneGeometry(340,0.28),
        new THREE.MeshStandardMaterial({color:0xe8ecec,roughness:0.8}));
      strip.rotation.x=-Math.PI/2; strip.position.set(-5,0.035,z); scene.add(strip);
    }
  }
  const trackClone = skeletonClone(trackG.scene);
  trackClone.traverse(o=>{ if(o.isMesh) o.receiveShadow=true; });
  scene.add(trackClone);

  const horses=[];
  for(const def of horseDefs){
    const i=def.no-1;
    const root=new THREE.Group();
    const model=skeletonClone(horseG.scene);
    model.rotation.y=Math.PI/2;
    model.traverse(o=>{
      if(o.isMesh){
        o.castShadow=true; o.frustumCulled=false;
        o.material=o.material.clone();
        o.material.color.setHex(TINTS[i%TINTS.length]);
        o.material.roughness=0.72;
      }
    });
    root.add(model);
    const bones={};
    model.traverse(o=>{ if(o.isBone) bones[o.name]=o; });
    const tack=buildTack(def);
    tack.group.position.set(0.02,1.33,0);
    root.add(tack.group);
    const reins=[];
    for(const s of [1,-1]){
      const rein=new THREE.Mesh(new THREE.CylinderGeometry(0.011,0.011,1,6),
        new THREE.MeshStandardMaterial({color:0x2a1c10,roughness:0.7}));
      rein.castShadow=true; root.add(rein);
      reins.push({mesh:rein,side:s});
    }
    const dn=60,dpos=new Float32Array(dn*3);
    const dgeo=new THREE.BufferGeometry();
    dgeo.setAttribute('position',new THREE.BufferAttribute(dpos,3));
    const dust=new THREE.Points(dgeo,new THREE.PointsMaterial({
      color:0xcbb894,size:0.16,transparent:true,opacity:0,depthWrite:false}));
    root.position.set(START_X,0,(i-3.5)*2.8);
    scene.add(root); scene.add(dust);
    horses.push({def,i,root,bones,hipsRestY:bones['hips'].position.y,
      legs:LEG_DEF.map(d=>({def:d})),tack:tack.group,jockey:tack.jockey,reins,
      laneZ:(i-3.5)*2.8,rank:order.indexOf(def.no),
      phaseOff:rand(process.seed+i*131.7),dust,dpos,dn,seed:(i+1)*7919});
  }

  const _v1=new THREE.Vector3(),_up=new THREE.Vector3(0,1,0);
  function updateReins(h){
    h.root.updateMatrixWorld(true);
    h.bones['head'].getWorldPosition(_v1);
    const bit=h.root.worldToLocal(_v1.clone()); bit.x+=0.17; bit.y-=0.15;
    for(const r of h.reins){
      const hand=new THREE.Vector3(0.64,1.47,r.side*0.14);
      hand.y+=h.tack.position.y-1.33;
      const d=bit.clone().sub(hand); d.z+=r.side*0.05;
      const len=d.length();
      r.mesh.position.copy(hand).addScaledVector(d,0.5);
      r.mesh.quaternion.setFromUnitVectors(_up,d.normalize());
      r.mesh.scale.set(1,len,1);
    }
  }
  // 镜头组合随进程种子变化（每场不同机位），reduced-motion 固定侧面跟随
  const shot = reducedMotion
    ? {sideY:3.2,sideZ:13.5,frontAt:4.2,finishZ:10}
    : {sideY:2.7+rand(process.seed*1.3)*1.1, sideZ:11.5+rand(process.seed*2.1)*3.5,
       frontAt:3.6+rand(process.seed*3.7)*2.0, finishZ:8.5+rand(process.seed*5.3)*3.5};
  function setTime(t){
    t=THREE.MathUtils.clamp(t,0,1);
    let leaderX=-1e9; const standings=[];
    for(const h of horses){
      const dist=processPosition(process,h.def.no,t)*FINISH_DIST;
      const x=START_X+dist;
      leaderX=Math.max(leaderX,x); standings.push({h,x});
      const speed=processSpeed(process,h.def.no,t)*12.4; // 归一化速度→步态强度
      const z=h.laneZ*(1-0.16*smooth(0.3,0.75,t));
      h.root.position.set(x,0,z);
      const phi=dist/STRIDE+h.phaseOff;
      const g=smooth(0.3,4.5,speed);
      const {pitch,bob}=poseGallop(h,phi,g);
      h.tack.position.y=1.33+bob;
      h.tack.rotation.z=pitch*0.9;
      h.jockey.position.y=Math.sin(phi*Math.PI*4+2.2)*0.030*g;
      h.jockey.position.x=Math.sin(phi*Math.PI*4+1.4)*0.025*g;
      h.jockey.rotation.z=Math.sin(phi*Math.PI*4+1.8)*0.035*g;
      updateReins(h);
      for(let k=0;k<h.dn;k++){
        const life=((t*durationMs/1000*1.6)+rand(h.seed+k))%1.0;
        const back=life*(2.2+speed*0.16);
        h.dpos[k*3]=x-1.1-back;
        h.dpos[k*3+1]=0.12+life*(0.7+rand(h.seed+k*3)*0.9)*g;
        h.dpos[k*3+2]=z+(rand(h.seed+k*7)-0.5)*(0.5+life*1.3);
      }
      h.dust.geometry.attributes.position.needsUpdate=true;
      h.dust.material.opacity=0.34*g;
    }
    standings.sort((a,b)=>b.x-a.x);
    rankEl.innerHTML='<b style="color:#ffd76a">实时名次</b><br>'+standings.slice(0,5).map((s,k)=>
      `${k+1}. <span style="display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;background:${cssHex(s.h.def.silk[0])}"></span>${s.h.def.no}号 ${s.h.def.name}`).join('<br>');
    const V3=(x,y,z)=>new THREE.Vector3(x,y,z);
    const s15=t*15;
    let pos=V3(leaderX-4,shot.sideY,shot.sideZ), look=V3(leaderX+6,1.6,-2);
    const k1=reducedMotion?0:smooth(shot.frontAt,shot.frontAt+1.2,s15); // 减少动态效果：固定侧面跟随镜头，不切镜
    pos.lerp(V3(leaderX+16,2.9,10.5),k1); look.lerp(V3(leaderX+1,1.6,0),k1);
    const k2=reducedMotion?0:smooth(0.80,0.94,t); // 领跑马接近终点才切终点机位，避免画面只剩空赛道
    pos.lerp(V3(73,2.7,shot.finishZ),k2); look.lerp(V3(Math.min(leaderX+3,63),1.6,0),k2);
    camera.position.copy(pos); camera.lookAt(look);
    moon.position.set(leaderX-40,70,55);
    moon.target.position.set(leaderX,0,0);
    renderer.render(scene,camera);
    const orderNow=standings.map(s=>s.h.def.no);
    window.__race3dStandings=orderNow;
    return orderNow;
  }

  let raf=null, done=false;
  const t0=performance.now();
  const controller={
    skip(){ if(done) return; done=true; cancelAnimationFrame(raf);
      const finalOrder=setTime(1); window.__race3dFinalOrder=finalOrder;
      if(onDone) onDone(finalOrder); },
    stop(){ cancelAnimationFrame(raf); done=true;
      renderer.dispose(); container.innerHTML=''; if(current===controller) current=null; },
  };
  current=controller;
  function frame(now){
    if(done) return;
    const t=Math.min(1,(now-t0)/durationMs);
    const standings=setTime(t);
    if(onTick) onTick(t,standings);
    if(t<1) raf=requestAnimationFrame(frame);
    else{ done=true; window.__race3dFinalOrder=standings; if(onDone) onDone(standings); }
  }
  setTime(0);
  raf=requestAnimationFrame(frame);
  return controller;
}

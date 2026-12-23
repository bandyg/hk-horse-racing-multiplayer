// 沙田赛日 · 共享比赛进程（real-race-process-20261223c）
// 2D 与 3D 共用同一条每匹马位置-时间曲线：起步反应、跑法站位、
// 中段位置交换、末段冲刺/力弱都由种子 + 马匹参数生成；
// 终点位置按服务器/游戏结算 order 锚定，冲线名次严格等于 order。
// 多人/account 由服务器生成后下发（所有客户端同一进程）；
// solo 用同一种子在本地确定性生成（同种子挑战可复现）。
export const RACE_PROCESS_VERSION = '20261223c';
export const PROCESS_STEPS = 80; // 81 个采样点，t=0..1

export function mulberry32(a){
  return function(){
    a|=0; a=a+0x6D2B79F5|0;
    let t=Math.imul(a^a>>>15,1|a);
    t=t+Math.imul(t^t>>>7,61|t)^t;
    return ((t^t>>>14)>>>0)/4294967296;
  };
}
export function hashSeed(...parts){
  let h=2166136261>>>0;
  const s=parts.join(':');
  for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619); }
  return h>>>0;
}
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const smooth=(a,b,x)=>{ const t=clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
const bump=(t,center,width)=>Math.exp(-((t-center)*(t-center))/(2*width*width));

// 共同速度基线：起步加速 → 巡航 → 末段略收，积分后归一化到 0..1。
function baseCurve(steps){
  const raw=[0];
  for(let k=1;k<=steps;k++){
    const t=(k-0.5)/steps;
    const v=0.42+0.78*smooth(0,0.16,t)-0.10*smooth(0.72,1,t)+0.05*Math.sin(t*Math.PI);
    raw.push(raw[k-1]+v/steps);
  }
  const total=raw[steps];
  return raw.map(x=>x/total);
}

const STYLE_EARLY={'前置':0.034,'跟前':0.016,'居中':-0.004,'后上':-0.032};
const STYLE_LATE={'前置':-0.020,'跟前':-0.004,'居中':0.008,'后上':0.030};

export function makeRaceProcess({horses,order,seed,dist=1400}){
  const rng=mulberry32(hashSeed('race-process',seed,order.join('-'),dist));
  const steps=PROCESS_STEPS;
  const base=baseCurve(steps);
  const rankOf=new Map(order.map((no,i)=>[no,i]));

  // 终点位置：冠军恰好冲线，其余按名次留真实马位差（随机但严格递增）。
  const finalPos=new Map(); let gap=0;
  order.forEach((no,i)=>{
    if(i>0) gap+=0.0045+rng()*0.0095; // 约 0.6–1.9 个马位（按全程比例）
    finalPos.set(no,1-gap);
  });

  // 每匹马的进程参数：与评分/跑法/档位/负磅/适性/赔率挂钩 + 种子波动。
  const params=horses.map(h=>{
    const ability=clamp(((h.rating??60)-60)/14,-1,1)
      +clamp((h.distSuit??0)*0.12+(h.goingSuit??0)*0.11,-0.35,0.35)
      -clamp(((h.weight??123)-123)/28,-0.3,0.3);
    const market=h.winOdds?clamp((Math.log(8)-Math.log(h.winOdds))/2.2,-1,1):0;
    const strength=clamp(ability*0.65+market*0.55,-1.2,1.2);
    const drawEdge=clamp((4.5-(h.draw??4.5))/14,-0.25,0.25);
    return {
      no:h.no,
      // 起步反应：前置/内档占先，但每场随机，有人慢闸有人抢出
      breakOut:(STYLE_EARLY[h.style]??0)+drawEdge*0.020+(rng()*2-1)*0.020+strength*0.006,
      // 巡航站位：强马大概率靠前，弱马容易被带开
      cruise:strength*0.030+(rng()*2-1)*0.016,
      // 中段一波位置交换（发力点每匹不同）
      midAmp:(rng()*2-1)*0.026+strength*0.006,
      midCenter:0.34+rng()*0.30,
      // 末段：后上冲刺、前置力弱，体力随机
      late:(STYLE_LATE[h.style]??0)+(rng()*2-1)*0.022+strength*0.008,
      lateCenter:0.72+rng()*0.16,
      // 全程细碎波动（两条不同频率的正弦，终点衰减为 0）
      wob1:(rng()*2-1)*0.010, wob1Phase:rng()*Math.PI*2,
      wob2:(rng()*2-1)*0.006, wob2Phase:rng()*Math.PI*2,
    };
  });

  function rawPositions(scale){
    const out={};
    for(const p of params){
      const fin=finalPos.get(p.no);
      const arr=new Array(steps+1);
      for(let k=0;k<=steps;k++){
        const t=k/steps;
        // 终点锚定：名次差距主要在后半程显现，前段靠真实站位说话
        const anchor=1-(1-fin)*smooth(0.30,1,t);
        const dev=scale*0.62*(
          p.breakOut*bump(t,0.16,0.17)
          +p.cruise*bump(t,0.45,0.34)
          +p.midAmp*bump(t,p.midCenter,0.16)
          +p.late*bump(t,p.lateCenter,0.15)
          +(p.wob1*Math.sin(t*Math.PI*2.3+p.wob1Phase)
            +p.wob2*Math.sin(t*Math.PI*4.7+p.wob2Phase))*Math.sin(Math.PI*t)
        );
        arr[k]=base[k]*anchor+dev*Math.sin(Math.PI*Math.min(1,t*1.02));
      }
      arr[0]=0; arr[steps]=fin;
      out[p.no]=arr;
    }
    return out;
  }

  // 保证每匹马位置严格递增（不倒退、不原地停）：若波动过大就整体缩放重算。
  let positions=null;
  for(let scale=1;scale>=0.3;scale-=0.1){
    const cand=rawPositions(scale);
    let ok=true;
    for(const no of Object.keys(cand)){
      const a=cand[no];
      for(let k=1;k<=steps;k++) if(a[k]-a[k-1]<0.0012){ ok=false; break; }
      if(!ok) break;
    }
    if(ok){ positions=cand; break; }
  }
  if(!positions) positions=rawPositions(0.3);
  // 最后一道保险：单调化（正常情况下不会触发明显修正）
  for(const no of Object.keys(positions)){
    const a=positions[no];
    for(let k=1;k<=steps;k++) if(a[k]<=a[k-1]) a[k]=a[k-1]+0.0008;
    const fin=finalPos.get(Number(no));
    if(a[steps]!==fin){ // 保持终点锚定：把修正量按比例摊回全程
      const excess=a[steps]-fin;
      for(let k=1;k<steps;k++) a[k]-=excess*(k/steps);
      a[steps]=fin;
    }
  }

  // 四舍五入到 5 位小数，减小下发体积且不影响名次（终点差距 >> 1e-5）
  for(const no of Object.keys(positions))
    positions[no]=positions[no].map(x=>Math.round(x*100000)/100000);

  return {
    version:RACE_PROCESS_VERSION,
    seed:Number(seed)>>>0,
    steps,
    order:[...order],
    positions,
  };
}

// t∈[0,1] 时某匹马的归一化位置（0=起步，1=冲线）。线性插值，
// 2D/3D 用同一函数 → 同一时刻排位先后完全一致。
export function processPosition(process,no,t){
  const a=process.positions[no]||process.positions[String(no)];
  if(!a) return 0;
  const x=clamp(t,0,1)*process.steps;
  const k=Math.min(process.steps-1,Math.floor(x));
  const f=x-k;
  return a[k]+(a[k+1]-a[k])*f;
}
export function processStandings(process,t){
  return Object.keys(process.positions).map(Number)
    .sort((a,b)=>processPosition(process,b,t)-processPosition(process,a,t)
      || process.order.indexOf(a)-process.order.indexOf(b));
}
export function processSpeed(process,no,t){
  const e=0.01;
  const t0=clamp(t-e,0,1), t1=clamp(t+e,0,1);
  return (processPosition(process,no,t1)-processPosition(process,no,t0))/Math.max(1e-6,t1-t0);
}

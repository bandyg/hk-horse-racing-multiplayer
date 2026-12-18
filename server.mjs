// 沙田赛日 · 在线房间多人版 — zero-dependency Node.js server (built-ins only).
// Server-authoritative: rooms, 30s betting window, race result, settlement, ranking.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID, randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PORT = Number(process.env.PORT || 3000);
const BET_SECONDS = Number(process.env.BET_SECONDS || 30);
const RACE_SECONDS = Number(process.env.RACE_SECONDS || 8);
const SETTLE_SECONDS = Number(process.env.SETTLE_SECONDS || 20);
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const START_BALANCE = 1000;
const STAKES = [10, 20, 50, 100];
const TAKEOUT = 0.175, RETURN = 1 - TAKEOUT;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- race model (adapted from single-player 《沙田赛日》) ----------
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const NAMES=["疾风少年","海港之星","夜色霓虹","金鞍客","云端漫步","维港晨光","山顶缆车","霓虹骑士","茶餐厅","叮叮车","太平山","星光大道","渔村灯火","自由港","码头号子","海风信使","金紫荆","旺角夜市","天星小轮","昂坪缆车","大澳渔村","浅水湾","赤柱市集","西贡海风","长洲包山","梅窝月色","吐露港","城门河","尖沙咀钟楼","霓虹雨","石澳浪花","南丫岛风","鲤鱼门","油麻地果栏","深水埗","九龙城寨","启德跑道","狮子山下","飞鹅山","大帽山云"];
const SILKS=[["#e63946","#ffffff"],["#1d6fd1","#ffd166"],["#2fae5f","#ffffff"],["#f5c451","#7b2d8b"],["#ff7b00","#112233"],["#9b5de5","#f1fa8c"],["#00b4d8","#ffffff"],["#ef476f","#073b4c"]];
const RACE_DEFS=[
 {venue:"沙田",dist:1200,going:"好地",cls:"第四班",tip:"短途 1200 米：内档容易守好位，外档要蚀位入弯。先看档位，再看赔率热不热。"},
 {venue:"跑马地",dist:1650,going:"好至快地",cls:"第三班",tip:"跑马地急弯夜赛，档位和跑位更关键；好至快地利速度型、前置马。"},
 {venue:"沙田",dist:1400,going:"好地",cls:"第三班",tip:"让磅赛的逻辑：评分高的马负磅重，是为了拉近差距。负磅太重，热门也要打折。"},
 {venue:"跑马地",dist:1800,going:"好至黏地",cls:"第二班",tip:"下过雨，场地转黏：黏地适性差的马入直路会散，有黏地证明的马占便宜。"},
 {venue:"沙田",dist:2000,going:"黏地",cls:"第二班",tip:"尾场长途黏地：路程适性和耐力决定一切，短途快马硬撑 2000 米往往力弱。"},
];
const STYLES=["前置","跟前","居中","后上"];

function sampleOrder(horses,rng){
  const pool=[...horses],order=[];
  while(pool.length){
    let tot=pool.reduce((s,h)=>s+h.trueP,0),r=rng()*tot,pick=pool[pool.length-1];
    for(const h of pool){r-=h.trueP;if(r<=0){pick=h;break;}}
    order.push(pick);pool.splice(pool.indexOf(pick),1);
  }
  return order;
}
function makeRaces(seedVal){
  const rng=mulberry32(seedVal);
  const names=[...NAMES];
  for(let i=names.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[names[i],names[j]]=[names[j],names[i]];}
  let ni=0;
  return RACE_DEFS.map((def,ri)=>{
    const draws=[1,2,3,4,5,6,7,8];
    for(let i=draws.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[draws[i],draws[j]]=[draws[j],draws[i]];}
    const base=52+ri*4;
    const horses=Array.from({length:8},(_,i)=>{
      const rating=Math.round(base+rng()*13);
      const formArr=Array.from({length:4},()=>Math.max(1,Math.min(10,Math.round(11-(rating-base)/2+(rng()*6-3)))));
      const formBonus=formArr.reduce((s,p)=>s+(6-p),0)/4*0.4;
      return {no:i+1,name:names[ni++],silk:SILKS[i],rating,form:formArr.join("-"),formBonus,
        weight:Math.round(113+(rating-50)*0.55+rng()*4),draw:draws[i],
        distSuit:Math.round(rng()*4-2),goingSuit:Math.round(rng()*4-2),
        style:STYLES[Math.floor(rng()*4)]};
    });
    const front=horses.filter(h=>h.style==="前置").length;
    horses.forEach(h=>{
      const drawPen=(h.draw-1)*(def.venue==="跑马地"?0.42:0.24)*(def.dist<=1400?1.25:0.7);
      const pace=front>=3?(h.style==="后上"?1.2:h.style==="前置"?-0.8:0):0;
      h.score=h.rating+h.formBonus+h.distSuit*1.6+h.goingSuit*1.5-(h.weight-123)*0.45-drawPen+pace;
    });
    const mx=Math.max(...horses.map(h=>h.score));
    let tot=0; horses.forEach(h=>{h.trueP=Math.exp((h.score-mx)/8.5);tot+=h.trueP;});
    horses.forEach(h=>h.trueP/=tot);
    const mc=mulberry32(seedVal*7+ri*131+17);
    horses.forEach(h=>{h.placeP=0;h.qP={};});
    const TRIALS=2500;
    for(let t=0;t<TRIALS;t++){
      const order=sampleOrder(horses,mc);
      order.slice(0,3).forEach(h=>h.placeP++);
      const a=order[0].no,b=order[1].no;
      horses[a-1].qP[b]=(horses[a-1].qP[b]||0)+1;
      horses[b-1].qP[a]=(horses[b-1].qP[a]||0)+1;
    }
    horses.forEach(h=>{h.placeP/=TRIALS;for(const k in h.qP)h.qP[k]/=TRIALS;});
    let mtot=0,ptot=0;
    horses.forEach(h=>{
      h.marketRaw=Math.pow(h.trueP,1.18)*Math.exp((rng()*2-1)*0.30); mtot+=h.marketRaw;
      h.placeRaw=Math.pow(h.placeP,1.15)*Math.exp((rng()*2-1)*0.30); ptot+=h.placeRaw;
    });
    horses.forEach(h=>{
      h.marketShare=0.78*(h.marketRaw/mtot)+0.22/8;
      h.winOdds=Math.max(1.05,RETURN/h.marketShare);
      h.placeShare=0.85*(h.placeRaw/ptot)+0.15/8;
      h.placeOdds=Math.max(1.05,Math.min(h.winOdds,RETURN/(3*h.placeShare)));
    });
    let qtot=0; const qRaw={};
    for(let i=0;i<8;i++)for(let j=i+1;j<8;j++){
      const p=horses[i].qP[horses[j].no]||0.001;
      qRaw[i+"-"+j]=Math.pow(p,1.15)*Math.exp((rng()*2-1)*0.28); qtot+=qRaw[i+"-"+j];
    }
    const qOdds={};
    for(const k in qRaw) qOdds[k]=Math.max(1.05,RETURN/(0.8*(qRaw[k]/qtot)+0.2/28));
    return {...def,index:ri,horses,qOdds};
  });
}
function betProbOdds(race,type,pickNos){
  const byNo=n=>race.horses[n-1];
  if(type==="win"){const h=byNo(pickNos[0]);return{p:h.trueP,odds:h.winOdds};}
  if(type==="place"){const h=byNo(pickNos[0]);return{p:h.placeP,odds:h.placeOdds};}
  const [a,b]=pickNos.map(byNo);
  const key=[Math.min(a.no,b.no)-1,Math.max(a.no,b.no)-1].join("-");
  return{p:a.qP[b.no]||0,odds:race.qOdds[key]};
}

// ---------- rooms (in-memory; restart clears rooms) ----------
const rooms=new Map();
const CODE_CHARS="ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newRoomCode(){
  for(let tries=0;tries<200;tries++){
    let c="";for(let i=0;i<5;i++)c+=CODE_CHARS[randomInt(CODE_CHARS.length)];
    if(!rooms.has(c))return c;
  }
  throw new Error("房间码生成失败，请重试");
}
function cleanNickname(v){
  const n=String(v??"").trim().replace(/\s+/g," ");
  if(!n||[...n].length>12)throw httpErr(400,"昵称需为 1–12 个字");
  return n;
}
function httpErr(status,msg){const e=new Error(msg);e.status=status;return e;}

function createRoom(nickname){
  const code=newRoomCode();
  const room={code,createdAt:Date.now(),lastActive:Date.now(),phase:"lobby",
    players:[],raceIdx:0,races:null,seed:null,bets:{},order:null,
    deadline:null,timer:null,settlement:null,history:[],prevRanks:{}};
  rooms.set(code,room);
  const host=addPlayer(room,nickname,true);
  return {room,player:host};
}
function addPlayer(room,nickname,isHost=false){
  if(room.players.length>=8)throw httpErr(409,"房间已满（最多 8 人）");
  if(room.players.some(p=>p.nickname===nickname))throw httpErr(409,"这个昵称已被占用，换一个吧");
  const player={id:randomUUID(),token:randomUUID(),nickname,isHost,
    balance:START_BALANCE,decisionScores:[],joinedAt:Date.now(),lastSeen:Date.now()};
  room.players.push(player);
  touch(room);
  return player;
}
function touch(room){room.lastActive=Date.now();}
function getRoom(code){
  const room=rooms.get(String(code||"").toUpperCase());
  if(!room)throw httpErr(404,"找不到这个房间，检查一下房间码");
  return room;
}
function authPlayer(room,token){
  const p=room.players.find(x=>x.token===token);
  if(!p)throw httpErr(401,"身份已失效，请重新加入房间");
  p.lastSeen=Date.now();touch(room);
  return p;
}
function rankings(room){
  return [...room.players]
    .map(p=>({playerId:p.id,nickname:p.nickname,isHost:p.isHost,balance:Math.round(p.balance),
      decisionAvg:p.decisionScores.length?Math.round(p.decisionScores.reduce((a,b)=>a+b,0)/p.decisionScores.length):null}))
    .sort((a,b)=>b.balance-a.balance||((b.decisionAvg??0)-(a.decisionAvg??0))||a.nickname.localeCompare(b.nickname,"zh"))
    .map((r,i)=>({...r,rank:i+1,prevRank:room.prevRanks[r.playerId]??null,
      rankDelta:room.prevRanks[r.playerId]!=null?room.prevRanks[r.playerId]-(i+1):0}));
}
function startMatch(room){
  room.seed=randomInt(100000,1000000);
  room.races=makeRaces(room.seed);
  room.raceIdx=0;room.history=[];room.prevRanks={};
  room.players.forEach(p=>{p.balance=START_BALANCE;p.decisionScores=[];});
  startBetting(room);
}
function startBetting(room){
  room.phase="betting";room.bets={};room.order=null;room.settlement=null;
  room.deadline=Date.now()+BET_SECONDS*1000;
  schedule(room,BET_SECONDS*1000,()=>startRacing(room));
}
function startRacing(room){
  if(room.phase!=="betting")return;
  const race=room.races[room.raceIdx];
  const rng=mulberry32(room.seed*31+room.raceIdx*997+5);
  room.order=sampleOrder(race.horses,rng).map(h=>h.no);
  room.phase="racing";
  room.deadline=Date.now()+RACE_SECONDS*1000;
  schedule(room,RACE_SECONDS*1000,()=>settle(room));
}
function settle(room){
  if(room.phase!=="racing")return;
  const race=room.races[room.raceIdx];
  const order=room.order, top3=order.slice(0,3), top2=order.slice(0,2);
  room.prevRanks=Object.fromEntries(rankings(room).map(r=>[r.playerId,r.rank]));
  const rows=room.players.map(p=>{
    const bet=room.bets[p.id]||null;
    const before=Math.round(p.balance);
    if(!bet){
      p.decisionScores.push(50);
      return {playerId:p.id,nickname:p.nickname,bet:null,hit:false,payout:0,delta:0,
        balanceBefore:before,balanceAfter:before,score:50,note:"弃权，未下注"};
    }
    let hit=false;
    if(bet.type==="win")hit=bet.picks[0]===order[0];
    if(bet.type==="place")hit=top3.includes(bet.picks[0]);
    if(bet.type==="quinella")hit=bet.picks.every(n=>top2.includes(n));
    const payout=hit?Math.round(bet.stake*bet.odds):0;
    const delta=payout-bet.stake;
    p.balance+=delta;
    const stakeFrac=bet.stake/Math.max(1,before);
    let score=55+bet.ev*90+(stakeFrac<=0.05?12:stakeFrac<=0.1?6:stakeFrac>0.2?-18:0);
    score=Math.max(0,Math.min(100,Math.round(score)));
    p.decisionScores.push(score);
    return {playerId:p.id,nickname:p.nickname,
      bet:{type:bet.type,picks:bet.picks,stake:bet.stake,odds:bet.odds,
        impliedP:1/bet.odds,modelP:bet.p,ev:bet.ev},
      hit,payout,delta,balanceBefore:before,balanceAfter:Math.round(p.balance),score,
      note:hit?"命中":"未命中"};
  });
  const winner=race.horses[order[0]-1];
  room.settlement={raceIdx:room.raceIdx,order,rows,
    review:{winnerNo:winner.no,winnerName:winner.name,
      horses:race.horses.map(h=>({no:h.no,name:h.name,winOdds:h.winOdds,trueP:h.trueP,impliedP:1/h.winOdds})),
      lesson:"赔率是价格：隐含胜率=1÷赔率。彩池约扣除 17.5%（以马会公布为准），没有价值判断时长期期望为负；找模型胜率高于隐含胜率的马。"}};
  room.history.push(room.settlement);
  const isLast=room.raceIdx>=4;
  room.phase=isLast?"final":"settlement";
  room.deadline=Date.now()+SETTLE_SECONDS*1000;
  if(!isLast)schedule(room,SETTLE_SECONDS*1000,()=>advance(room));
  else clearTimer(room);
  touch(room);
}
function advance(room){
  if(room.phase!=="settlement")return;
  room.raceIdx++;
  startBetting(room);
}
function schedule(room,ms,fn){
  clearTimer(room);
  room.timer=setTimeout(()=>{room.timer=null;try{fn();}catch(e){console.error(e);}},ms);
  if(room.timer.unref)room.timer.unref();
}
function clearTimer(room){if(room.timer){clearTimeout(room.timer);room.timer=null;}}
setInterval(()=>{
  const now=Date.now();
  for(const [code,room] of rooms){
    if(now-room.lastActive>ROOM_TTL_MS){clearTimer(room);rooms.delete(code);}
  }
},60*1000).unref();

// ---------- public state (never leaks true probabilities before settlement) ----------
function publicRace(room){
  if(!room.races)return null;
  const race=room.races[room.raceIdx];
  return {index:race.index,venue:race.venue,dist:race.dist,going:race.going,cls:race.cls,tip:race.tip,
    horses:race.horses.map(h=>({no:h.no,name:h.name,silk:h.silk,rating:h.rating,form:h.form,
      weight:h.weight,draw:h.draw,distSuit:h.distSuit,goingSuit:h.goingSuit,style:h.style,
      winOdds:h.winOdds,placeOdds:h.placeOdds})),
    qOdds:race.qOdds};
}
function publicState(room,me){
  const now=Date.now();
  return {
    serverNow:now,roomCode:room.code,phase:room.phase,raceIdx:room.raceIdx,raceCount:5,
    deadline:room.deadline,secondsLeft:room.deadline?Math.max(0,(room.deadline-now)/1000):null,
    betSeconds:BET_SECONDS,raceSeconds:RACE_SECONDS,
    you:{playerId:me.id,nickname:me.nickname,isHost:me.isHost,balance:Math.round(me.balance),
      bet:room.bets[me.id]?{type:room.bets[me.id].type,picks:room.bets[me.id].picks,
        stake:room.bets[me.id].stake,odds:room.bets[me.id].odds}:null},
    players:room.players.map(p=>({playerId:p.id,nickname:p.nickname,isHost:p.isHost,
      balance:Math.round(p.balance),hasBet:Boolean(room.bets[p.id]),
      online:now-p.lastSeen<15000})),
    race:(room.phase==="lobby")?null:publicRace(room),
    order:(room.phase==="racing"||room.phase==="settlement"||room.phase==="final")?room.order:null,
    settlement:(room.phase==="settlement"||room.phase==="final")?room.settlement:null,
    leaderboard:rankings(room),
    finalRanking:room.phase==="final"?rankings(room):null,
  };
}


function leaveRoom(room,player){
  room.players=room.players.filter(p=>p.id!==player.id);
  delete room.bets[player.id];
  delete room.prevRanks[player.id];
  if(!room.players.length){clearTimer(room);rooms.delete(room.code);return;}
  if(player.isHost){
    room.players.sort((a,b)=>a.joinedAt-b.joinedAt);
    room.players.forEach((p,i)=>p.isHost=i===0);
  }
  touch(room);
}
function endMatch(room){
  clearTimer(room);
  room.phase="lobby";room.raceIdx=0;room.races=null;room.seed=null;
  room.bets={};room.order=null;room.settlement=null;room.history=[];room.prevRanks={};
  room.deadline=null;
  room.players.forEach(p=>{p.balance=START_BALANCE;p.decisionScores=[];});
  touch(room);
}

// ---------- HTTP ----------
const clientHtml=await readFile(path.join(__dirname,"public","index.html"),"utf8").catch(()=>null);
const soloHtml=await readFile(path.join(__dirname,"public","solo.html"),"utf8").catch(()=>null);
function sendJson(res,status,obj){
  const body=JSON.stringify(obj);
  res.writeHead(status,{"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store","content-length":Buffer.byteLength(body)});
  res.end(body);
}
async function readJson(req){
  const chunks=[];let size=0;
  for await(const c of req){size+=c.length;if(size>64*1024)throw httpErr(413,"请求太大了");chunks.push(c);}
  if(!chunks.length)return {};
  try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}
  catch{throw httpErr(400,"请求格式不对");}
}
function placeBet(room,player,body){
  if(room.phase!=="betting")throw httpErr(409,"现在不是下注时间");
  if(Date.now()>room.deadline)throw httpErr(409,"下注已截止");
  const type=body.type;
  if(!["win","place","quinella"].includes(type))throw httpErr(400,"玩法只能是独赢/位置/连赢");
  const picks=Array.isArray(body.picks)?body.picks.map(Number):[];
  const need=type==="quinella"?2:1;
  if(picks.length!==need||picks.some(n=>!Number.isInteger(n)||n<1||n>8)||new Set(picks).size!==picks.length)
    throw httpErr(400,need===2?"连赢要选两匹不同的马":"请选择一匹马");
  const stake=Number(body.stake);
  if(!STAKES.includes(stake))throw httpErr(400,"注码只能是 10/20/50/100");
  if(stake>player.balance)throw httpErr(400,"注码超过你的余额");
  const race=room.races[room.raceIdx];
  const {p,odds}=betProbOdds(race,type,picks);
  room.bets[player.id]={type,picks,stake,odds,p,ev:p*odds-1,at:Date.now()};
  touch(room);
  return room.bets[player.id];
}

const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url||"/","http://localhost");
    const parts=url.pathname.split("/").filter(Boolean);
    if(req.method==="GET"&&(url.pathname==="/"||url.pathname==="/index.html")){
      if(!clientHtml)throw httpErr(500,"客户端文件缺失");
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
      return res.end(clientHtml);
    }
    if(req.method==="GET"&&(url.pathname==="/solo"||url.pathname==="/solo.html")){
      if(!soloHtml)throw httpErr(500,"单人版文件缺失");
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
      return res.end(soloHtml);
    }
    if(req.method==="GET"&&url.pathname==="/health")return sendJson(res,200,{ok:true,rooms:rooms.size});
    if(parts[0]!=="api")throw httpErr(404,"找不到这个页面");

    if(req.method==="POST"&&parts.length===2&&parts[1]==="rooms"){
      const body=await readJson(req);
      const {room,player}=createRoom(cleanNickname(body.nickname));
      return sendJson(res,201,{roomCode:room.code,playerId:player.id,token:player.token,
        state:publicState(room,player)});
    }
    if(parts.length>=3&&parts[1]==="rooms"){
      const room=getRoom(parts[2]);
      const action=parts[3];
      if(req.method==="POST"&&action==="join"){
        if(room.phase!=="lobby")throw httpErr(409,"比赛已经开始，不能中途加入");
        const body=await readJson(req);
        const player=addPlayer(room,cleanNickname(body.nickname));
        return sendJson(res,200,{roomCode:room.code,playerId:player.id,token:player.token,
          state:publicState(room,player)});
      }
      if(req.method==="GET"&&action==="state"){
        const me=authPlayer(room,url.searchParams.get("token"));
        return sendJson(res,200,{state:publicState(room,me)});
      }
      if(req.method==="POST"&&["start","bet","next","rematch","leave","end"].includes(action)){
        const body=await readJson(req);
        const me=authPlayer(room,body.token);
        if(action==="bet"){
          placeBet(room,me,body);
          return sendJson(res,200,{state:publicState(room,me)});
        }
        if(action==="leave"){
          leaveRoom(room,me);
          return sendJson(res,200,{left:true});
        }
        if(!me.isHost)throw httpErr(403,"只有房主可以这样做");
        if(action==="start"){
          if(room.phase!=="lobby")throw httpErr(409,"比赛已经开始了");
          startMatch(room);
        }else if(action==="next"){
          if(room.phase!=="settlement")throw httpErr(409,"现在还不能进入下一场");
          clearTimer(room);advance(room);
        }else if(action==="end"){
          if(room.phase==="lobby")throw httpErr(409,"比赛还没开始");
          endMatch(room);
        }else if(action==="rematch"){
          if(room.phase!=="final"&&room.phase!=="lobby")throw httpErr(409,"比赛还没结束");
          clearTimer(room);startMatch(room);
        }
        touch(room);
        return sendJson(res,200,{state:publicState(room,me)});
      }
    }
    throw httpErr(404,"找不到这个接口");
  }catch(e){
    sendJson(res,e.status||500,{error:e.message||"服务器出错了"});
  }
});
server.listen(PORT,()=>{
  console.log(`沙田赛日多人版已启动: http://localhost:${PORT}  (下注 ${BET_SECONDS}s/场, 比赛动画 ${RACE_SECONDS}s)`);
  console.log("同一 Wi-Fi 的朋友用这台机器的局域网 IP 打开，例如 http://192.168.1.10:"+PORT);
});

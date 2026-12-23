// 沙田赛日 · 在线房间多人版 — Node.js server (built-ins, plus the mongodb driver for account storage).
// Server-authoritative: rooms, 30s betting window, race result, settlement, ranking.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { randomUUID, randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { makeRaceProcess, hashSeed } from "./public/race3d/race-process.js";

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
    players:[],raceIdx:0,races:null,seed:null,bets:{},order:null,process:null,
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
  room.phase="betting";room.bets={};room.order=null;room.process=null;room.settlement=null;
  room.deadline=Date.now()+BET_SECONDS*1000;
  schedule(room,BET_SECONDS*1000,()=>startRacing(room));
}
function startRacing(room){
  if(room.phase!=="betting")return;
  const race=room.races[room.raceIdx];
  const rng=mulberry32(room.seed*31+room.raceIdx*997+5);
  room.order=sampleOrder(race.horses,rng).map(h=>h.no);
  // 真实比赛进程：服务器生成每匹马位置曲线并下发，所有客户端 2D/3D 看到同一排位变化
  room.process=makeRaceProcess({horses:race.horses,order:room.order,
    seed:hashSeed(room.seed,room.raceIdx,"process"),dist:race.dist});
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
    process:(room.phase==="racing"||room.phase==="settlement"||room.phase==="final")?room.process:null,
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
  room.bets={};room.order=null;room.process=null;room.settlement=null;room.history=[];room.prevRanks={};
  room.deadline=null;
  room.players.forEach(p=>{p.balance=START_BALANCE;p.decisionScores=[];});
  touch(room);
}


// ---------- account mode: email OTP + persistent balance + leaderboard ----------
// Storage: MongoDB Atlas when MONGODB_URI is set (db: MONGODB_DB, default shatian).
// Without MONGODB_URI an in-memory adapter is used for LOCAL TESTING ONLY
// (data is lost on restart). Production MUST set MONGODB_URI.
// Mail: Resend API when RESEND_API_KEY is set; otherwise dev mode logs the
// OTP code to the server console (the code is never returned to clients).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const MONGODB_URI = process.env.MONGODB_URI || "";
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const MAIL_FROM = process.env.MAIL_FROM || "沙田赛日 <onboarding@resend.dev>";
const OTP_SECRET = process.env.OTP_SECRET || randomBytes(32).toString("hex");
if (!process.env.OTP_SECRET) console.warn("[account] OTP_SECRET not set: using a per-process secret (OTP codes die on restart). Set OTP_SECRET in production.");
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_SENDS_PER_HOUR = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BANKRUPT_BELOW = 10; // balance < 10 => bankrupt, reset to START_BALANCE
const DEV_ENDPOINTS = process.env.ENABLE_DEV_ENDPOINTS === "1" && !MONGODB_URI;

const sha256 = s => createHash("sha256").update(s).digest("hex");
const otpHash = (email, code) => createHmac("sha256", OTP_SECRET).update(email + ":" + code).digest("hex");
function safeEq(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
function cleanEmail(v) {
  const e = String(v ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254) throw httpErr(400, "邮箱格式不对");
  return e;
}

// ----- storage adapters (same interface) -----
function mongoAdapter(uri) {
  // MongoDB Atlas via the official driver, loaded lazily so guest/multiplayer
  // mode still runs even if the package is absent. Collections mirror the
  // original tables; field names (balance/peak/total_races/bankruptcies)
  // are unchanged so handlers and the leaderboard keep their semantics.
  const dbName = process.env.MONGODB_DB || "shatian";
  let cols = null;
  async function connect() {
    if (cols) return cols;
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(uri, {
      appName: "shatian-race-day",
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 5,
    });
    await client.connect();
    const db = client.db(dbName);
    cols = {
      users: db.collection("users"),
      otps: db.collection("otp_codes"),
      sessions: db.collection("sessions"),
      races: db.collection("account_races"),
    };
    await Promise.all([
      cols.users.createIndex({ email: 1 }, { unique: true }),
      cols.users.createIndex({ balance: -1, peak: -1, total_races: 1 }),
      cols.otps.createIndex({ email: 1 }, { unique: true }),
      // Clean up stale OTP docs an hour after expiry (keeps the 1h send window intact).
      cols.otps.createIndex({ expires_at: 1 }, { expireAfterSeconds: 3600 }),
      cols.sessions.createIndex({ token_hash: 1 }, { unique: true }),
      cols.sessions.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
      // At most one unsettled race per account.
      cols.races.createIndex({ user_id: 1 },
        { unique: true, partialFilterExpression: { status: "open" } }),
      cols.races.createIndex({ user_id: 1, created_at: -1 }),
    ]);
    return cols;
  }
  const strip = d => { if (!d) return null; const { _id, ...rest } = d; return rest; };
  const asUser = d => d ? { ...strip(d), id: d._id } : null;
  return {
    kind: "mongodb",
    async init() { await connect(); },
    async getOtp(email) {
      const c = await connect();
      return strip(await c.otps.findOne({ email }));
    },
    async putOtp(o) {
      const c = await connect();
      await c.otps.updateOne({ email: o.email }, { $set: {
        email: o.email, code_hash: o.code_hash,
        expires_at: new Date(o.expires_at), attempts: 0,
        last_sent_at: new Date(), send_count: o.send_count,
        window_start: new Date(o.window_start),
      } }, { upsert: true });
    },
    async incOtpAttempts(email) {
      const c = await connect();
      await c.otps.updateOne({ email }, { $inc: { attempts: 1 } });
    },
    async deleteOtp(email) {
      const c = await connect();
      await c.otps.deleteOne({ email });
    },
    async getUserByEmail(email) {
      const c = await connect();
      return asUser(await c.users.findOne({ email }));
    },
    async getUserById(id) {
      const c = await connect();
      return asUser(await c.users.findOne({ _id: id }));
    },
    async createUser(u) {
      const c = await connect();
      try {
        await c.users.insertOne({ _id: u.id, email: u.email, nickname: u.nickname,
          balance: START_BALANCE, peak: START_BALANCE, total_races: 0,
          bankruptcies: 0, created_at: new Date() });
      } catch (e) {
        if (e.code !== 11000) throw e; // lost a parallel registration; reuse winner
      }
      return this.getUserByEmail(u.email);
    },
    async createSession(s) {
      const c = await connect();
      await c.sessions.insertOne({ token_hash: s.token_hash, user_id: s.user_id,
        expires_at: new Date(s.expires_at) });
    },
    async getSession(tokenHash) {
      const c = await connect();
      return strip(await c.sessions.findOne({ token_hash: tokenHash }));
    },
    async deleteSession(tokenHash) {
      const c = await connect();
      await c.sessions.deleteOne({ token_hash: tokenHash });
    },
    async getOpenRace(userId) {
      const c = await connect();
      const r = strip(await c.races.findOne({ user_id: userId, status: "open" }));
      return r ? { ...r, id: r.race_id } : null;
    },
    async createRace(r) {
      const c = await connect();
      // Partial unique index throws 11000 if another open race already exists;
      // the handler catches that and resumes the existing race.
      await c.races.insertOne({ _id: r.id, race_id: r.id, user_id: r.user_id,
        seed: r.seed, race_index: r.race_index, race: r.race, status: "open",
        bet: null, result: null, created_at: new Date(), settled_at: null });
    },
    // Atomically claim settlement: only the first caller gets the doc back.
    async claimSettle(raceId, bet, result) {
      const c = await connect();
      const doc = await c.races.findOneAndUpdate(
        { _id: raceId, status: "open" },
        { $set: { status: "settled", bet, result, settled_at: new Date() } },
        { returnDocument: "after" });
      return Boolean(doc);
    },
    async applyRaceOutcome(userId, o) {
      const c = await connect();
      const doc = await c.users.findOneAndUpdate({ _id: userId }, {
        $set: { balance: o.balance },
        $max: { peak: o.peakCandidate },
        $inc: { total_races: 1, bankruptcies: o.bankrupt ? 1 : 0 },
      }, { returnDocument: "after" });
      return asUser(doc);
    },
    async leaderboard(limit) {
      const c = await connect();
      const rows = await c.users.find({})
        .sort({ balance: -1, peak: -1, total_races: 1 }).limit(limit).toArray();
      return rows.map(asUser);
    },
    async devSetBalance(userId, balance) { // dev/test only, never enabled with MONGODB_URI
      const c = await connect();
      await c.users.updateOne({ _id: userId }, { $set: { balance } });
    },
  };
}

function memoryAdapter() {
  const users = new Map(), byEmail = new Map(), otps = new Map(),
    sessions = new Map(), races = new Map();
  const clone = o => o ? JSON.parse(JSON.stringify(o)) : o;
  return {
    kind: "memory",
    async init() { console.warn("[account] MONGODB_URI not set: in-memory storage, LOCAL TESTING ONLY. Production must set MONGODB_URI (MongoDB Atlas)."); },
    async getOtp(email) { return clone(otps.get(email)) || null; },
    async putOtp(o) { otps.set(o.email, { ...o, last_sent_at: Date.now() }); },
    async incOtpAttempts(email) { const o = otps.get(email); if (o) o.attempts++; },
    async deleteOtp(email) { otps.delete(email); },
    async getUserByEmail(email) { return clone(users.get(byEmail.get(email))) || null; },
    async getUserById(id) { return clone(users.get(id)) || null; },
    async createUser(u) {
      const user = { ...u, balance: START_BALANCE, peak: START_BALANCE, total_races: 0, bankruptcies: 0 };
      users.set(u.id, user); byEmail.set(u.email, u.id);
      return clone(user);
    },
    async createSession(s) { sessions.set(s.token_hash, { ...s }); },
    async getSession(tokenHash) { return clone(sessions.get(tokenHash)) || null; },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async getOpenRace(userId) {
      for (const r of races.values()) if (r.user_id === userId && r.status === "open") return clone(r);
      return null;
    },
    async createRace(r) { races.set(r.id, { ...r, status: "open", bet: null, result: null }); },
    async claimSettle(raceId, bet, result) {
      const r = races.get(raceId);
      if (!r || r.status !== "open") return false;
      r.status = "settled"; r.bet = bet; r.result = result;
      return true;
    },
    async applyRaceOutcome(userId, o) {
      const u = users.get(userId);
      u.balance = o.balance; u.peak = Math.max(u.peak, o.peakCandidate);
      u.total_races++; if (o.bankrupt) u.bankruptcies++;
      return clone(u);
    },
    async leaderboard(limit) {
      return [...users.values()].map(clone)
        .sort((a, b) => b.balance - a.balance || b.peak - a.peak || a.total_races - b.total_races)
        .slice(0, limit);
    },
    async devSetBalance(userId, balance) { const u = users.get(userId); if (u) u.balance = balance; },
  };
}

const db = MONGODB_URI ? mongoAdapter(MONGODB_URI) : memoryAdapter();
let dbReady = null;
function ensureDb() {
  if (!dbReady) dbReady = db.init().catch(e => { dbReady = null; throw e; });
  return dbReady;
}

// ----- mail -----
async function sendOtpEmail(email, code) {
  if (!RESEND_API_KEY) {
    // Dev mode only: code goes to the server log, never to the client.
    console.log(`[account][dev-mail] OTP for ${email}: ${code}`);
    return;
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${RESEND_API_KEY}` },
    body: JSON.stringify({
      from: MAIL_FROM, to: [email],
      subject: "《沙田赛日》登录验证码",
      text: `你的《沙田赛日》登录验证码是 ${code}，10 分钟内有效。\n如非本人操作，请忽略本邮件。\n（虚构模拟游戏，虚拟金币，不涉及真实投注。）`,
    }),
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    console.error("[account] Resend send failed", r.status, d.message || "");
    throw httpErr(502, "验证码邮件发送失败，请稍后再试");
  }
}

// ----- account helpers -----
function publicUser(u) {
  return {
    id: u.id, email: u.email, nickname: u.nickname,
    tag: u.id.replace(/-/g, "").slice(-4),
    balance: Math.round(u.balance), peak: Math.round(u.peak),
    totalRaces: u.total_races, bankruptcies: u.bankruptcies,
  };
}
function publicAccountRace(row) {
  const race = typeof row.race === "string" ? JSON.parse(row.race) : row.race;
  return {
    raceId: row.id, status: row.status,
    venue: race.venue, dist: race.dist, going: race.going, cls: race.cls, tip: race.tip,
    horses: race.horses.map(h => ({
      no: h.no, name: h.name, silk: h.silk, rating: h.rating, form: h.form,
      weight: h.weight, draw: h.draw, distSuit: h.distSuit, goingSuit: h.goingSuit,
      style: h.style, winOdds: h.winOdds, placeOdds: h.placeOdds,
    })),
    qOdds: race.qOdds,
  };
}
async function authAccount(req) {
  const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization || "");
  if (!m) throw httpErr(401, "请先登录");
  const sess = await db.getSession(sha256(m[1].trim()));
  if (!sess || +new Date(sess.expires_at) < Date.now()) throw httpErr(401, "登录已过期，请重新登录");
  const user = await db.getUserById(sess.user_id);
  if (!user) throw httpErr(401, "登录已过期，请重新登录");
  return user;
}

// ----- account API handler; returns true if the route was handled -----
async function handleAccountApi(req, res, url, parts) {
  const route = parts.slice(1).join("/"); // after "api"
  const isAccountRoute = route.startsWith("auth/") || route.startsWith("account/") ||
    route === "leaderboard" || route.startsWith("dev/");
  if (!isAccountRoute) return false;
  await ensureDb();

  if (req.method === "GET" && route === "leaderboard") {
    const rows = await db.leaderboard(100);
    sendJson(res, 200, {
      leaderboard: rows.map((u, i) => ({
        rank: i + 1, nickname: u.nickname, tag: u.id.replace(/-/g, "").slice(-4),
        balance: Math.round(u.balance), peak: Math.round(u.peak),
        totalRaces: u.total_races, bankruptcies: u.bankruptcies,
      })),
    });
    return true;
  }

  if (req.method === "POST" && route === "auth/request-otp") {
    const body = await readJson(req);
    const email = cleanEmail(body.email);
    const now = Date.now();
    const prev = await db.getOtp(email);
    let sendCount = 1, windowStart = now;
    if (prev) {
      const lastSent = +new Date(prev.last_sent_at);
      if (now - lastSent < OTP_RESEND_COOLDOWN_MS)
        throw httpErr(429, "验证码发送太频繁，请 1 分钟后再试");
      if (now - +new Date(prev.window_start) < 3600e3) {
        if (prev.send_count >= OTP_MAX_SENDS_PER_HOUR)
          throw httpErr(429, "验证码发送次数已达上限，请 1 小时后再试");
        sendCount = prev.send_count + 1; windowStart = +new Date(prev.window_start);
      }
    }
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    await db.putOtp({ email, code_hash: otpHash(email, code), expires_at: now + OTP_TTL_MS, send_count: sendCount, window_start: windowStart });
    await sendOtpEmail(email, code);
    sendJson(res, 200, { ok: true, message: "验证码已发送，请查收邮箱（10 分钟内有效）" });
    return true;
  }

  if (req.method === "POST" && route === "auth/verify-otp") {
    const body = await readJson(req);
    const email = cleanEmail(body.email);
    const code = String(body.code ?? "").trim();
    if (!/^\d{6}$/.test(code)) throw httpErr(400, "验证码是 6 位数字");
    const row = await db.getOtp(email);
    if (!row || +new Date(row.expires_at) < Date.now())
      throw httpErr(400, "验证码已过期，请重新获取");
    if (row.attempts >= OTP_MAX_ATTEMPTS)
      throw httpErr(429, "验证码尝试次数过多，请重新获取");
    if (!safeEq(otpHash(email, code), row.code_hash)) {
      await db.incOtpAttempts(email);
      throw httpErr(400, "验证码不正确");
    }
    let user = await db.getUserByEmail(email);
    if (!user) {
      if (!body.nickname) {
        sendJson(res, 200, { needNickname: true, message: "新账号，请设置昵称后再次提交" });
        return true;
      }
      user = await db.createUser({ id: randomUUID(), email, nickname: cleanNickname(body.nickname) });
    }
    await db.deleteOtp(email);
    const token = randomBytes(32).toString("base64url");
    await db.createSession({ token_hash: sha256(token), user_id: user.id, expires_at: Date.now() + SESSION_TTL_MS });
    sendJson(res, 200, { token, user: publicUser(user) });
    return true;
  }

  if (req.method === "POST" && route === "auth/logout") {
    const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization || "");
    if (m) await db.deleteSession(sha256(m[1].trim()));
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === "GET" && route === "account/me") {
    const user = await authAccount(req);
    const open = await db.getOpenRace(user.id);
    sendJson(res, 200, { user: publicUser(user), openRace: open ? publicAccountRace(open) : null });
    return true;
  }

  if (req.method === "POST" && route === "account/race/start") {
    const user = await authAccount(req);
    await readJson(req).catch(() => ({}));
    let open = await db.getOpenRace(user.id);
    if (!open) {
      const seed = randomInt(100000, 1000000);
      const raceIndex = randomInt(0, RACE_DEFS.length);
      const race = makeRaces(seed)[raceIndex];
      open = { id: randomUUID(), user_id: user.id, seed, race_index: raceIndex, race, status: "open" };
      try { await db.createRace(open); }
      catch (e) { open = await db.getOpenRace(user.id); if (!open) throw e; } // lost a race to a parallel start
    }
    sendJson(res, 200, { user: publicUser(user), race: publicAccountRace(open) });
    return true;
  }

  if (req.method === "POST" && route === "account/race/bet") {
    const user = await authAccount(req);
    const body = await readJson(req);
    const open = await db.getOpenRace(user.id);
    if (!open || (body.raceId && body.raceId !== open.id))
      throw httpErr(409, "没有待下注的比赛，请先开始下一场");
    const type = body.type;
    if (!["win", "place", "quinella"].includes(type)) throw httpErr(400, "玩法只能是独赢/位置/连赢");
    const picks = Array.isArray(body.picks) ? body.picks.map(Number) : [];
    const need = type === "quinella" ? 2 : 1;
    if (picks.length !== need || picks.some(n => !Number.isInteger(n) || n < 1 || n > 8) || new Set(picks).size !== picks.length)
      throw httpErr(400, need === 2 ? "连赢要选两匹不同的马" : "请选择一匹马");
    const stake = Number(body.stake);
    if (!STAKES.includes(stake)) throw httpErr(400, "注码只能是 10/20/50/100");
    if (stake > user.balance) throw httpErr(400, "注码超过你的 balance");
    const race = typeof open.race === "string" ? JSON.parse(open.race) : open.race;
    const { p, odds } = betProbOdds(race, type, picks);
    const order = sampleOrder(race.horses, mulberry32(open.seed * 31 + open.race_index * 997 + 5)).map(h => h.no);
    const top3 = order.slice(0, 3), top2 = order.slice(0, 2);
    let hit = false;
    if (type === "win") hit = picks[0] === order[0];
    if (type === "place") hit = top3.includes(picks[0]);
    if (type === "quinella") hit = picks.every(n => top2.includes(n));
    const payout = hit ? Math.round(stake * odds) : 0;
    const delta = payout - stake;
    const balanceBefore = Math.round(user.balance);
    let balanceAfter = balanceBefore + delta;
    const bankrupt = balanceAfter < BANKRUPT_BELOW;
    const peakCandidate = balanceAfter;
    if (bankrupt) balanceAfter = START_BALANCE;
    const bet = { type, picks, stake, odds };
    const result = {
      order, hit, payout, delta, balanceBefore, balanceAfter, bankrupt,
      // 真实比赛进程曲线（2D/3D 共用，终点名次与 order 一致）
      process: makeRaceProcess({horses:race.horses,order,
        seed:hashSeed(open.seed,open.race_index,"process"),dist:race.dist}),
      review: {
        winnerNo: order[0], winnerName: race.horses[order[0] - 1].name,
        modelP: p, impliedP: 1 / odds, ev: p * odds - 1,
        horses: race.horses.map(h => ({ no: h.no, name: h.name, winOdds: h.winOdds, trueP: h.trueP, impliedP: 1 / h.winOdds })),
        lesson: "赔率是价格：隐含胜率=1÷赔率。彩池约扣除 17.5%（以马会公布为准），没有价值判断时长期期望为负；找模型胜率高于隐含胜率的马。",
      },
    };
    // One bet per race: only the first settlement claim wins.
    if (!await db.claimSettle(open.id, bet, result))
      throw httpErr(409, "这一场已经下注结算过了");
    const updated = await db.applyRaceOutcome(user.id, { balance: balanceAfter, peakCandidate, bankrupt });
    sendJson(res, 200, { bet, result, user: publicUser(updated) });
    return true;
  }

  // Dev/test only: enabled solely with ENABLE_DEV_ENDPOINTS=1 and no MONGODB_URI.
  if (DEV_ENDPOINTS && req.method === "POST" && route === "dev/set-balance") {
    const user = await authAccount(req);
    const body = await readJson(req);
    await db.devSetBalance(user.id, Math.round(Number(body.balance)));
    sendJson(res, 200, { ok: true });
    return true;
  }

  throw httpErr(404, "找不到这个接口");
}

// ---------- HTTP ----------
const clientHtml=await readFile(path.join(__dirname,"public","index.html"),"utf8").catch(()=>null);
const soloHtml=await readFile(path.join(__dirname,"public","solo.html"),"utf8").catch(()=>null);
const accountHtml=await readFile(path.join(__dirname,"public","account.html"),"utf8").catch(()=>null);
// ---------- 3D 比赛画面静态资源（public/race3d/，本地 vendor，无 CDN） ----------
const STATIC_TYPES={".js":"text/javascript; charset=utf-8",".b64":"text/plain; charset=utf-8",".md":"text/markdown; charset=utf-8"};
const staticCache=new Map();
async function serveRace3d(req,res,pathname,versioned){
  const rel=decodeURIComponent(pathname.slice("/race3d/".length));
  if(!rel||rel.includes("..")||rel.startsWith("/"))throw httpErr(404,"找不到这个页面");
  const ext=rel.slice(rel.lastIndexOf("."));
  const type=STATIC_TYPES[ext];
  if(!type)throw httpErr(404,"找不到这个页面");
  let entry=staticCache.get(rel);
  if(!entry){
    const raw=await readFile(path.join(__dirname,"public","race3d",rel)).catch(()=>null);
    if(!raw)throw httpErr(404,"找不到这个页面");
    entry={raw,gz:gzipSync(raw,{level:9})};
    staticCache.set(rel,entry);
  }
  const useGz=/\bgzip\b/.test(req.headers["accept-encoding"]||"");
  const body=useGz?entry.gz:entry.raw;
  // 带 ?v= 版本号的资产长缓存 immutable（发新版换版本号即可破缓存）；
  // 无版本号的只缓存 1 天。HTML 本身 no-store，不会拿到旧页。
  res.writeHead(200,{"content-type":type,
    "cache-control":versioned?"public, max-age=31536000, immutable":"public, max-age=86400",
    "vary":"accept-encoding",
    ...(useGz?{"content-encoding":"gzip"}:{}),"content-length":body.length});
  return res.end(body);
}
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
    if(req.method==="GET"&&(url.pathname==="/account"||url.pathname==="/account.html")){
      if(!accountHtml)throw httpErr(500,"账号版文件缺失");
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
      return res.end(accountHtml);
    }
    if(req.method==="GET"&&url.pathname.startsWith("/race3d/"))return serveRace3d(req,res,url.pathname,url.searchParams.has("v"));
    if(req.method==="GET"&&url.pathname==="/health")return sendJson(res,200,{ok:true,rooms:rooms.size});
    if(parts[0]!=="api")throw httpErr(404,"找不到这个页面");
    if(await handleAccountApi(req,res,url,parts))return;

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

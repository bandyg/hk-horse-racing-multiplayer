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
const BANKRUPT_BELOW = 10;
const INVITE_BONUS_EARLY = 5000; // 见下方炒股日 INVITE_BONUS（同值） // balance < 10 => bankrupt, reset to START_BALANCE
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
      stock: db.collection("stock_accounts"),
      boss: db.collection("boss_accounts"),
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
      cols.stock.createIndex({ user_id: 1 }, { unique: true }),
      cols.boss.createIndex({ user_id: 1 }, { unique: true }),
      cols.users.createIndex({ invite_code: 1 }, { unique: true, sparse: true }),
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
          bankruptcies: 0, created_at: new Date(),
          invite_code: u.invite_code || null, invite_count: 0,
          invited_by: null, invite_bonus_pending: 0 });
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
    // ----- 炒股日 stock_accounts -----
    async getStockAccount(userId) {
      const c = await connect();
      return strip(await c.stock.findOne({ user_id: userId }));
    },
    async putStockAccount(doc) {
      const c = await connect();
      const { _id, ...rest } = doc;
      await c.stock.replaceOne({ user_id: doc.user_id },
        { ...rest, updated_at: new Date() }, { upsert: true });
    },
    async allStockAccounts(limit) {
      const c = await connect();
      const rows = await c.stock.find({}).limit(limit).toArray();
      return rows.map(strip);
    },
    async getUserByInviteCode(code) {
      const c = await connect();
      return asUser(await c.users.findOne({ invite_code: code }));
    },
    // ----- 老板模拟器 boss_accounts -----
    async getBossAccount(userId) {
      const c = await connect();
      return strip(await c.boss.findOne({ user_id: userId }));
    },
    async putBossAccount(doc) {
      const c = await connect();
      const { _id, ...rest } = doc;
      await c.boss.replaceOne({ user_id: doc.user_id },
        { ...rest, updated_at: new Date() }, { upsert: true });
    },
    async allBossAccounts(limit) {
      const c = await connect();
      const rows = await c.boss.find({}).limit(limit).toArray();
      return rows.map(strip);
    },
    async updateUserFields(userId, set, inc) {
      const c = await connect();
      const upd = {};
      if (set && Object.keys(set).length) upd.$set = set;
      if (inc && Object.keys(inc).length) upd.$inc = inc;
      if (Object.keys(upd).length) await c.users.updateOne({ _id: userId }, upd);
      return this.getUserById(userId);
    },
  };
}

function memoryAdapter() {
  const users = new Map(), byEmail = new Map(), otps = new Map(),
    sessions = new Map(), races = new Map(), stock = new Map(), boss = new Map();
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
      const user = { ...u, balance: START_BALANCE, peak: START_BALANCE, total_races: 0, bankruptcies: 0,
        invite_code: u.invite_code || null, invite_count: 0, invited_by: null, invite_bonus_pending: 0 };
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
    async getStockAccount(userId) { return clone(stock.get(userId)) || null; },
    async putStockAccount(doc) { stock.set(doc.user_id, clone(doc)); },
    async allStockAccounts(limit) { return [...stock.values()].map(clone).slice(0, limit); },
    async getUserByInviteCode(code) {
      for (const u of users.values()) if (u.invite_code === code) return clone(u);
      return null;
    },
    async getBossAccount(userId) { return clone(boss.get(userId)) || null; },
    async putBossAccount(doc) { boss.set(doc.user_id, clone(doc)); },
    async allBossAccounts(limit) { return [...boss.values()].map(clone).slice(0, limit); },
    async updateUserFields(userId, set, inc) {
      const u = users.get(userId); if (!u) return null;
      if (set) Object.assign(u, set);
      if (inc) for (const k in inc) u[k] = (u[k] || 0) + inc[k];
      return clone(u);
    },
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
      user = await db.createUser({ id: randomUUID(), email, nickname: cleanNickname(body.nickname),
        invite_code: randomBytes(4).toString("hex") });
      // 好友邀请：新用户带邀请码注册，双方各得虚拟金（进炒股账户时发放）
      const inviteCode = String(body.invite ?? "").trim().toLowerCase();
      if (/^[0-9a-f]{8}$/.test(inviteCode)) {
        const inviter = await db.getUserByInviteCode(inviteCode).catch(() => null);
        if (inviter && inviter.id !== user.id && (inviter.invite_count || 0) < INVITE_MAX) {
          await db.updateUserFields(user.id, { invited_by: inviter.id }, { invite_bonus_pending: INVITE_BONUS });
          await db.updateUserFields(inviter.id, {}, { invite_count: 1, invite_bonus_pending: INVITE_BONUS });
          user = await db.getUserById(user.id);
        }
      }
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

// ---------- 炒股日：世界一个房（单一全球虚构市场） ----------
// 市场进程 = 种子(日期) + 服务器时间 的纯函数：冷启动/重启不丢市场，
// 所有人同一时刻同一价格。交易服务端校验，客户端不能改价。
const INVITE_BONUS = INVITE_BONUS_EARLY;
const INVITE_MAX = 20;          // 每人最多邀请奖励 20 人（防刷）
const STOCK_START_CASH = 100000;
const STOCK_GUEST_CARRY_CAP = 120000; // 游客转注册资产衔接上限（防刷）
const STOCK_FEE = 0.0005;
const STOCK_DAY_TICKS = 300;    // 真实1秒=交易1分钟，5分钟一交易日
let stockTimeOffsetMs = 0;      // 仅 dev 测试调整时钟

const STOCK_SECTORS = ["科技","新能源","医药","消费","金融","制造"];
const STOCK_DEFS = [
 ["LX01","星澜半导",0,86],["LX02","云栖智能",0,64],["LX03","量子织网",0,42],["LX04","深蓝算力",0,118],
 ["NY01","曜阳储能",1,38],["NY02","风屿电力",1,22],["NY03","氢澜动力",1,27],["NY04","极光电池",1,55],
 ["YY01","仁心制药",2,47],["YY02","青囊生物",2,73],["YY03","安澜医疗",2,31],["YY04","回春堂",2,18],
 ["XF01","满堂红餐饮",3,26],["XF02","山外山茶业",3,15],["XF03","锦鲤零售",3,34],["XF04","夜航船酒业",3,92],
 ["JR01","澜江银行",4,12],["JR02","恒岳保险",4,44],["JR03","金桥证券",4,19],["JR04","丰年信托",4,28],
 ["ZZ01","重山重工",5,21],["ZZ02","天工精机",5,58],["ZZ03","远航船舶",5,16],["ZZ04","星尘材料",5,39]
];
function stockHash(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0}
function stockGauss(rng){let u=0,v=0;while(!u)u=rng();while(!v)v=rng();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v)}
const STOCKS = STOCK_DEFS.map(a=>{const r=mulberry32(stockHash("stock"+a[0]));
  return {code:a[0],name:a[1],sector:a[2],init:a[3],beta:0.7+r()*0.9,
    vol:0.0009+r()*0.0013,quality:(r()-0.46)*0.00006,phase:r()*6.28}});
const STOCK_BY_CODE = Object.fromEntries(STOCKS.map((s,i)=>[s.code,i]));
function stockPhaseOf(t){if(t<10)return{name:"盘前",trade:false};if(t<130)return{name:"上午盘",trade:true};
  if(t<160)return{name:"午休",trade:false};if(t<280)return{name:"下午盘",trade:true};return{name:"已收盘",trade:false}}
function stockClockOf(t){const m=9*60+20+t;return String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0")}
const STOCK_NEWS_T=[
 {k:"earn+",w:3,t:s=>`${s.name} 发布财报：净利润超预期，机构上调评级`,imp:[0.02,0.055]},
 {k:"earn-",w:3,t:s=>`${s.name} 财报不及预期，管理层下调全年指引`,imp:[-0.055,-0.02]},
 {k:"order",w:2,t:s=>`${s.name} 拿下大额订单，市场反应积极`,imp:[0.015,0.04]},
 {k:"rumor",w:2,t:s=>`传闻 ${s.name} 核心产品出问题，公司尚未回应`,imp:[-0.04,-0.015]},
 {k:"deny",w:1,t:s=>`${s.name} 辟谣：传闻不实，经营一切正常`,imp:[0.01,0.03]},
 {k:"sector+",w:2,sec:true,t:s=>`政策利好${STOCK_SECTORS[s.sector]}板块，资金涌入`,imp:[0.012,0.03]},
 {k:"sector-",w:2,sec:true,t:s=>`${STOCK_SECTORS[s.sector]}板块遭监管问询，整体承压`,imp:[-0.03,-0.012]},
 {k:"mkt+",w:1,mkt:true,t:()=>"央行释放流动性，市场情绪回暖",imp:[0.006,0.016]},
 {k:"mkt-",w:1,mkt:true,t:()=>"外围市场大跌，恐慌情绪蔓延",imp:[-0.02,-0.008]},
 {k:"swan",w:1,t:s=>`黑天鹅：${s.name} 突发重大事项，股价剧烈波动`,imp:null}
];
function stockBasePrice(st,cycle){return st.init*Math.exp(0.22*Math.sin(cycle/37+st.phase)+0.10*Math.sin(cycle/11+st.phase*2))}
// 与原型 generateDay 完全一致的纯函数引擎（种子+cycle 确定性）
function generateStockDay(seed,cycle){
  const rng=mulberry32(stockHash(seed+"|"+cycle));
  const events=[];const nEv=6+Math.floor(rng()*5);
  for(let i=0;i<nEv;i++){
    let tot=0;for(const n of STOCK_NEWS_T)tot+=n.w;let x=rng()*tot,tpl=STOCK_NEWS_T[0];
    for(const n of STOCK_NEWS_T){x-=n.w;if(x<=0){tpl=n;break}}
    const st=STOCKS[Math.floor(rng()*STOCKS.length)];
    const imp=tpl.imp?tpl.imp[0]+rng()*(tpl.imp[1]-tpl.imp[0]):(rng()<0.5?-1:1)*(0.05+rng()*0.06);
    events.push({tick:5+Math.floor(rng()*270),code:tpl.mkt?null:st.code,
      sector:tpl.sec?st.sector:null,text:tpl.t(st),imp});
  }
  events.sort((a,b)=>a.tick-b.tick);
  const mktRet=new Float64Array(STOCK_DAY_TICKS),
    secRet=STOCK_SECTORS.map(()=>new Float64Array(STOCK_DAY_TICKS));
  let mMom=(rng()-0.5)*0.0006;const sent=(rng()-0.5)*2;
  const sMom=STOCK_SECTORS.map(()=>(rng()-0.5)*0.0008);
  for(let t=0;t<STOCK_DAY_TICKS;t++){
    mMom=mMom*0.90+stockGauss(rng)*0.00005;
    mktRet[t]=mMom+stockGauss(rng)*0.0006+sent*0.00002;
    for(let s=0;s<6;s++){sMom[s]=sMom[s]*0.88+stockGauss(rng)*0.00007;
      secRet[s][t]=sMom[s]+stockGauss(rng)*0.0007}
  }
  const shock=STOCKS.map(()=>new Float64Array(STOCK_DAY_TICKS));
  for(const ev of events){
    STOCKS.forEach((st,i)=>{
      const hit=ev.code?st.code===ev.code:(ev.sector!==null?st.sector===ev.sector:true);
      if(!hit)return;const w=ev.code?1:(ev.sector!==null?0.8:0.7);
      for(let k=0;k<25&&ev.tick+k<STOCK_DAY_TICKS;k++)
        shock[i][ev.tick+k]+=ev.imp*w*(1-k/25)/16;
    });
  }
  const series=STOCKS.map((st,i)=>{
    const r2=mulberry32(stockHash(seed+"|"+cycle+"|"+st.code));
    const open=stockBasePrice(st,cycle)*Math.exp(stockGauss(r2)*0.012);
    const arr=new Float64Array(STOCK_DAY_TICKS);let lp=Math.log(open);
    for(let t=0;t<STOCK_DAY_TICKS;t++){
      if(stockPhaseOf(t).trade){
        lp+=st.quality+st.beta*mktRet[t]+secRet[st.sector][t]+stockGauss(r2)*st.vol+shock[i][t];
        lp=Math.max(Math.log(open*0.85),Math.min(Math.log(open*1.15),lp)); // ±15% 涨跌停
      }
      arr[t]=Math.max(0.5,Math.exp(lp));
    }
    return {open,prices:arr};
  });
  return {events,series};
}
// 服务器时间（UTC+8）→ 种子(日期)/cycle/tick
function stockNow(){
  const now=new Date(Date.now()+stockTimeOffsetMs+8*3600e3);
  const seed=""+now.getUTCFullYear()+String(now.getUTCMonth()+1).padStart(2,"0")
    +String(now.getUTCDate()).padStart(2,"0");
  const sec=now.getUTCHours()*3600+now.getUTCMinutes()*60+now.getUTCSeconds();
  return {seed,cycle:Math.floor(sec/STOCK_DAY_TICKS),tick:sec%STOCK_DAY_TICKS,now};
}
let stockDayCache={key:"",day:null};
function stockMarket(){
  const {seed,cycle,tick}=stockNow();
  const key=seed+"|"+cycle;
  if(stockDayCache.key!==key)stockDayCache={key,day:generateStockDay(seed,cycle)};
  return {seed,cycle,tick,day:stockDayCache.day,phase:stockPhaseOf(tick)};
}
function stockPrice(mkt,code){return mkt.day.series[STOCK_BY_CODE[code]].prices[mkt.tick]}
function stockEquity(doc,mkt){
  let mv=0;
  for(const code in (doc.holdings||{})){
    if(STOCK_BY_CODE[code]===undefined)continue;
    mv+=doc.holdings[code].shares*stockPrice(mkt,code);
  }
  return {cash:doc.cash,mv,eq:doc.cash+mv};
}
// 周赛季：以周一(UTC+8)日期为赛季 id
function stockSeasonId(){
  const now=new Date(Date.now()+stockTimeOffsetMs+8*3600e3);
  const dow=(now.getUTCDay()+6)%7; // 周一=0
  const mon=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-dow));
  return "S"+mon.getUTCFullYear()+String(mon.getUTCMonth()+1).padStart(2,"0")
    +String(mon.getUTCDate()).padStart(2,"0");
}
function stockSeasonTitle(rank,ret,total){
  if(rank===1&&ret>0)return "股神";
  if(rank<=3&&ret>0)return "高手";
  if(rank===total&&ret<0&&total>3)return "韭菜王";
  if(ret<=-0.1)return "深套中";
  if(ret>=0.1)return "新锐";
  return "";
}
// 打开炒股账户：赛季滚动、邀请奖励发放、破产重置都在这里统一处理
async function stockAccountFor(user,mkt,{create=false,guestEquity=null}={}){
  let doc=await db.getStockAccount(user.id);
  let changed=false;
  if(!doc){
    if(!create)return null;
    // 游客转注册：以当前游客资产为起点，上限 12 万防刷，下限 1000
    let start=STOCK_START_CASH;
    if(guestEquity!==null&&Number.isFinite(+guestEquity))
      start=Math.min(STOCK_GUEST_CARRY_CAP,Math.max(1000,Math.round(+guestEquity)));
    doc={user_id:user.id,nickname:user.nickname,cash:start,holdings:{},
      bankruptcies:0,trades:0,peak_equity:start,
      season_id:stockSeasonId(),season_start_equity:start,
      created_at:new Date().toISOString()};
    changed=true;
  }
  if(doc.nickname!==user.nickname){doc.nickname=user.nickname;changed=true;}
  // 邀请奖励待发放 → 进现金
  const pending=user.invite_bonus_pending||0;
  if(pending>0){
    doc.cash+=pending;changed=true;
    await db.updateUserFields(user.id,{invite_bonus_pending:0},{});
    user.invite_bonus_pending=0;
  }
  let {eq}=stockEquity(doc,mkt);
  if(eq<1000){ // 破产重置
    doc.cash=STOCK_START_CASH;doc.holdings={};doc.bankruptcies=(doc.bankruptcies||0)+1;
    doc.season_id=stockSeasonId();doc.season_start_equity=STOCK_START_CASH;
    eq=STOCK_START_CASH;changed=true;
  }else if(doc.season_id!==stockSeasonId()){
    doc.season_id=stockSeasonId();doc.season_start_equity=eq;changed=true;
  }
  if(eq>(doc.peak_equity||0)){doc.peak_equity=eq;changed=true;}
  if(changed)await db.putStockAccount(doc);
  return doc;
}
function publicStockAccount(user,doc,mkt){
  const {cash,mv,eq}=stockEquity(doc,mkt);
  const seasonStart=doc.season_start_equity||eq;
  return {nickname:doc.nickname,cash:Math.round(cash),mv:Math.round(mv),
    equity:Math.round(eq),peakEquity:Math.round(doc.peak_equity||eq),
    bankruptcies:doc.bankruptcies||0,trades:doc.trades||0,
    holdings:Object.entries(doc.holdings||{}).filter(([,h])=>h.shares>0).map(([code,h])=>{
      const p=stockPrice(mkt,code),st=STOCKS[STOCK_BY_CODE[code]];
      return {code,name:st.name,shares:h.shares,cost:+h.cost.toFixed(2),
        price:+p.toFixed(2),pnl:Math.round((p-h.cost)*h.shares)};
    }),
    season:{id:doc.season_id,startEquity:Math.round(seasonStart),
      ret:seasonStart>0?eq/seasonStart-1:0},
    invite:{code:user.invite_code||null,count:user.invite_count||0,
      bonusPerInvite:INVITE_BONUS,maxInvites:INVITE_MAX,
      invitedBy:Boolean(user.invited_by)}};
}
const STOCK_AI_NAMES=["追涨小王","价值老李","梭哈阿强","定投小美","波段高手","韭菜本韭","消息灵通","躺平君"];
function stockAiEquity(name,mkt){
  const r=mulberry32(stockHash(mkt.seed+"|ai|"+name));
  const drift=(r()-0.44)*0.35,amp=0.05+r()*0.12,ph=r()*6.28;
  return STOCK_START_CASH*Math.exp(drift*(mkt.cycle%20)/20+amp*Math.sin(mkt.tick/60+ph)+drift*0.3);
}
async function handleStockApi(req,res,url,parts){
  if(parts[1]!=="stock")return false;
  const route=parts.slice(2).join("/");
  const mkt=stockMarket();

  if(req.method==="GET"&&route==="market"){
    sendJson(res,200,{
      serverNow:Date.now(),seed:mkt.seed,cycle:mkt.cycle,tick:mkt.tick,
      clock:stockClockOf(mkt.tick),phase:mkt.phase.name,tradeable:mkt.phase.trade,
      seasonId:stockSeasonId(),sectors:STOCK_SECTORS,
      stocks:STOCKS.map((st,i)=>{
        const s=mkt.day.series[i],p=s.prices[mkt.tick];
        return {code:st.code,name:st.name,sector:st.sector,
          open:+s.open.toFixed(2),price:+p.toFixed(2),
          chg:+(p/s.open-1).toFixed(4),
          series:Array.from(s.prices.slice(0,mkt.tick+1),v=>+v.toFixed(2))};
      }),
      events:mkt.day.events.filter(e=>e.tick<=mkt.tick)
        .map(e=>({tick:e.tick,clock:stockClockOf(e.tick),text:e.text})),
    });
    return true;
  }

  if(req.method==="GET"&&route==="leaderboard"){
    await ensureDb();
    const type=url.searchParams.get("type")==="season"?"season":"total";
    const docs=await db.allStockAccounts(1000);
    const sid=stockSeasonId();
    const rows=docs.map(doc=>{
      const {eq}=stockEquity(doc,mkt);
      const start=doc.season_id===sid?(doc.season_start_equity||eq):eq; // 未进本赛季者收益记 0
      return {nickname:doc.nickname,equity:Math.round(eq),
        seasonRet:start>0?eq/start-1:0,bankruptcies:doc.bankruptcies||0,ai:false};
    });
    for(const name of STOCK_AI_NAMES){
      const eq=stockAiEquity(name,mkt);
      rows.push({nickname:name+" 🤖",equity:Math.round(eq),
        seasonRet:eq/STOCK_START_CASH-1,bankruptcies:0,ai:true});
    }
    rows.sort((a,b)=>type==="season"
      ? b.seasonRet-a.seasonRet||b.equity-a.equity
      : b.equity-a.equity);
    sendJson(res,200,{type,seasonId:sid,leaderboard:rows.slice(0,100).map((r,i)=>({
      rank:i+1,...r,seasonRet:+r.seasonRet.toFixed(4),
      title:type==="season"?stockSeasonTitle(i+1,r.seasonRet,rows.length):""}))});
    return true;
  }

  // 以下需要登录（复用赛马 OTP 会话）
  await ensureDb();

  if(req.method==="GET"&&route==="me"){
    const user=await authAccount(req);
    if(!user.invite_code){ // 老赛马用户补邀请码
      const code=randomBytes(4).toString("hex");
      await db.updateUserFields(user.id,{invite_code:code},{});
      user.invite_code=code;
    }
    const doc=await stockAccountFor(user,mkt);
    sendJson(res,200,{user:publicUser(user),
      account:doc?publicStockAccount(user,doc,mkt):null,
      invite:{code:user.invite_code,count:user.invite_count||0,
        bonusPerInvite:INVITE_BONUS,maxInvites:INVITE_MAX}});
    return true;
  }

  if(req.method==="POST"&&route==="init"){
    const user=await authAccount(req);
    const body=await readJson(req).catch(()=>({}));
    if(!user.invite_code){
      const code=randomBytes(4).toString("hex");
      await db.updateUserFields(user.id,{invite_code:code},{});
      user.invite_code=code;
    }
    const doc=await stockAccountFor(user,mkt,{create:true,guestEquity:body.guestEquity});
    sendJson(res,200,{account:publicStockAccount(user,doc,mkt)});
    return true;
  }

  if(req.method==="POST"&&route==="trade"){
    const user=await authAccount(req);
    const body=await readJson(req);
    const code=String(body.code||"");
    if(STOCK_BY_CODE[code]===undefined)throw httpErr(400,"没有这只股票");
    const side=body.side;
    if(side!=="buy"&&side!=="sell")throw httpErr(400,"只能买入或卖出");
    const qty=Math.floor(Number(body.qty));
    if(!Number.isInteger(qty)||qty<=0||qty>1000000)throw httpErr(400,"股数不对");
    if(!mkt.phase.trade)throw httpErr(409,mkt.phase.name+"，不能交易");
    const doc=await stockAccountFor(user,mkt,{create:true});
    const price=stockPrice(mkt,code);
    const amount=price*qty,fee=Math.max(1,amount*STOCK_FEE);
    doc.holdings=doc.holdings||{};
    if(side==="buy"){
      if(amount+fee>doc.cash)
        throw httpErr(400,`现金不够：需 ${Math.round(amount+fee)}，只有 ${Math.round(doc.cash)}`);
      doc.cash-=amount+fee;
      const h=doc.holdings[code]||{shares:0,cost:0};
      h.cost=(h.cost*h.shares+amount+fee)/(h.shares+qty);h.shares+=qty;
      doc.holdings[code]=h;
    }else{
      const h=doc.holdings[code];
      if(!h||h.shares<qty)throw httpErr(400,`持仓不够：只有 ${h?h.shares:0} 股`);
      doc.cash+=amount-fee;h.shares-=qty;
      if(h.shares===0)delete doc.holdings[code];
    }
    doc.trades=(doc.trades||0)+1;
    await db.putStockAccount(doc);
    const fresh=await stockAccountFor(user,mkt); // 破产/赛季/峰值统一处理
    sendJson(res,200,{trade:{code,side,qty,price:+price.toFixed(2),fee:Math.round(fee)},
      account:publicStockAccount(user,fresh,mkt)});
    return true;
  }

  // Dev/test only: 调整市场时钟（验证午休禁交易/赛季滚动）
  if(DEV_ENDPOINTS&&req.method==="POST"&&route==="dev/set-time"){
    const body=await readJson(req);
    stockTimeOffsetMs=Number(body.offsetMs)||0;
    stockDayCache={key:"",day:null};
    const m2=stockMarket();
    sendJson(res,200,{ok:true,seed:m2.seed,cycle:m2.cycle,tick:m2.tick,phase:m2.phase.name,seasonId:stockSeasonId()});
    return true;
  }

  throw httpErr(404,"找不到这个接口");
}

// ---------- 老板模拟器·KPI竞技场：世界一个房（异步竞技） ----------
// 与炒股日/沙田赛日共用 OTP 账户；老板数据独立 boss_accounts 集合。
// 规则沿用 AI 对手版手感：只能鞭策锁定的一个王牌；鞭策 KPI 大涨压力大涨，
// 压力满 100 崩溃 KPI 腰斩；安抚压力-30 KPI+3；保护挡一次攻击（24h 有效）；
// 使绊子目标 KPI-12~20、25% 被抓反扣 6~12；抢 KPI 偷 8~14。
// 异步：行动力每 2 小时恢复 1 点、上限 6；同目标攻击冷却 4 小时；
// 压力每小时自然衰减 1。AI 老板存库懒推进（每 2 小时一动，种子确定性），
// 冷启动不丢进程，榜单不空；真实玩家多了自然挤下 AI。
const BOSS_AP_MAX=6, BOSS_AP_REGEN_MS=2*3600e3, BOSS_ATTACK_CD_MS=4*3600e3;
const BOSS_GUARD_MS=24*3600e3, BOSS_INVITE_CASH=5000;
const BOSS_ACES=[
 {name:"阿强",trait:"摸鱼王",skill:7,grit:5,emoji:"🦥"},
 {name:"小美",trait:"邀功精",skill:8,grit:6,emoji:"💄"},
 {name:"老周",trait:"技术强脾气差",skill:10,grit:4,emoji:"🧑‍💻"},
 {name:"阿杰",trait:"天天想离职",skill:8,grit:3,emoji:"🚪"},
 {name:"小琳",trait:"老实肯干",skill:7,grit:9,emoji:"🌱"}];
const BOSS_AI_NAMES=["王总","李总","张总","刘总","陈总","杨总","赵总"];
let bossTimeOffsetMs=0; // 仅 dev 测试调整时钟
const bossNowMs=()=>Date.now()+bossTimeOffsetMs;
function bossSeasonId(){
  const now=new Date(bossNowMs()+8*3600e3);
  const dow=(now.getUTCDay()+6)%7;
  const mon=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-dow));
  return "S"+mon.getUTCFullYear()+String(mon.getUTCMonth()+1).padStart(2,"0")
    +String(mon.getUTCDate()).padStart(2,"0");
}
const bossRnd=(rng,a,b)=>Math.round(a+rng()*(b-a));
function bossLog(doc,text,kind="info",fromId=null,fromName=null){
  doc.log=doc.log||[];
  doc.log.unshift({at:bossNowMs(),text,kind,from_id:fromId,from_name:fromName});
  doc.log=doc.log.slice(0,50);
}
function bossCheckBreak(doc){
  if(doc.stress>=100){doc.kpi=Math.floor(doc.kpi/2);doc.stress=55;
    doc.breaks=(doc.breaks||0)+1;
    bossLog(doc,`💥 王牌 ${doc.ace.name} 被鞭策崩了，KPI 腰斩到 ${doc.kpi}！`,"break");
    return true;}
  return false;
}
// 时间推进：行动力恢复、压力衰减、保护过期、赛季滚动。返回是否有变化。
function bossTouch(doc){
  const now=bossNowMs();let changed=false;
  const apElapsed=Math.floor((now-(doc.ap_updated_at||now))/BOSS_AP_REGEN_MS);
  if(apElapsed>0){
    if(doc.ap<BOSS_AP_MAX){doc.ap=Math.min(BOSS_AP_MAX,doc.ap+apElapsed);changed=true;}
    doc.ap_updated_at=(doc.ap>=BOSS_AP_MAX)?now:(doc.ap_updated_at+apElapsed*BOSS_AP_REGEN_MS);
    changed=true;
  }
  const decayH=Math.floor((now-(doc.decay_at||now))/3600e3);
  if(decayH>0){if(doc.stress>0){doc.stress=Math.max(0,doc.stress-decayH);changed=true;}
    doc.decay_at=(doc.decay_at||now)+decayH*3600e3;changed=true;}
  if(doc.guard&&doc.guard_until&&now>doc.guard_until){doc.guard=false;changed=true;}
  if(doc.season_id!==bossSeasonId()){
    doc.season_id=bossSeasonId();doc.season_start_kpi=doc.kpi;changed=true;}
  return changed;
}
async function bossEnsureAi(){
  const now=bossNowMs();
  for(let j=0;j<BOSS_AI_NAMES.length;j++){
    const name=BOSS_AI_NAMES[j],id="ai:"+name;
    let doc=await db.getBossAccount(id);
    if(!doc){
      const r=mulberry32(stockHash("boss-ai-init|"+name));
      const ace={...BOSS_ACES[j%5],name:BOSS_ACES[j%5].name+(j>=5?"·分身":"")};
      doc={user_id:id,nickname:name,ai:true,ace,kpi:bossRnd(r,16,26),
        stress:bossRnd(r,5,25),guard:false,guard_until:0,cash:0,
        ap:BOSS_AP_MAX,ap_updated_at:now,decay_at:now,cooldowns:{},log:[],
        breaks:0,attacks_made:0,attacks_received:0,total_actions:0,
        season_id:bossSeasonId(),season_start_kpi:0,last_ai_slot:Math.floor(now/BOSS_AP_REGEN_MS),
        created_at:new Date(now).toISOString()};
      doc.season_start_kpi=doc.kpi;
      await db.putBossAccount(doc);
    }
  }
}
// AI 懒推进：每个 2 小时槽位一动，种子按 (AI名,槽位) 确定性；
// 动作分布对齐 AI 版 aiTurn（压力高安抚、约半数鞭策、部分打榜首、部分保护）。
async function bossAdvanceAi(){
  await bossEnsureAi();
  const now=bossNowMs(),slot=Math.floor(now/BOSS_AP_REGEN_MS);
  let docs=await db.allBossAccounts(1000);
  const byId=new Map(docs.map(d=>[d.user_id,d]));
  const dirty=new Set();
  for(const name of BOSS_AI_NAMES){
    const doc=byId.get("ai:"+name);if(!doc)continue;
    if(bossTouch(doc))dirty.add(doc.user_id);
    let from=doc.last_ai_slot??slot;
    if(slot-from>36)from=slot-36; // 冷启动最多补 3 天
    for(let sl=from+1;sl<=slot;sl++){
      const rng=mulberry32(stockHash("boss-ai|"+name+"|"+sl));
      const leader=[...byId.values()].sort((a,b)=>b.kpi-a.kpi)[0];
      const r=rng();
      if(doc.stress>72){doc.stress=Math.max(0,doc.stress-30);doc.kpi+=3;doc.cash+=300;}
      else if(r<0.55||!leader||leader.user_id===doc.user_id){
        const g=bossRnd(rng,9,16)+doc.ace.skill;doc.kpi+=g;doc.cash+=g*100;
        doc.stress+=Math.max(8,24-doc.ace.grit*2);bossCheckBreak(doc);
      }else if(r<0.75){
        bossAttack(doc,leader,rng()<0.5?"sabotage":"steal",rng);
        dirty.add(leader.user_id);
      }else if(r<0.88){doc.guard=true;doc.guard_until=now+BOSS_GUARD_MS;}
      else{const g=bossRnd(rng,9,16)+doc.ace.skill;doc.kpi+=g;doc.cash+=g*100;
        doc.stress+=Math.max(8,24-doc.ace.grit*2);bossCheckBreak(doc);}
      doc.total_actions=(doc.total_actions||0)+1;
    }
    if(doc.last_ai_slot!==slot){doc.last_ai_slot=slot;dirty.add(doc.user_id);}
  }
  for(const id of dirty)await db.putBossAccount(byId.get(id));
  return [...byId.values()];
}
// 攻击结算（from/to 均为 boss doc）；rng 可注入便于 AI 确定性与测试。
function bossAttack(from,to,kind,rng=Math.random,force=null){
  from.attacks_made=(from.attacks_made||0)+1;
  if(to.guard&&bossNowMs()<(to.guard_until||Infinity)){
    to.guard=false;
    bossLog(to,`🛡️ ${from.nickname} 想对你的王牌 ${to.ace.name} 下手，被保护挡下了。`,"blocked",from.user_id,from.nickname);
    bossLog(from,`🛡️ 你对 ${to.nickname} 的 ${to.ace.name} 下手，被对方的保护挡下了。`,"blocked");
    return {result:"blocked"};
  }
  to.attacks_received=(to.attacks_received||0)+1;
  if(kind==="sabotage"){
    const caught=force==="caught"?true:force==="success"?false:rng()<0.25;
    if(caught){
      const loss=bossRnd(rng,6,12);from.kpi=Math.max(0,from.kpi-loss);
      bossLog(from,`🚨 你派王牌给 ${to.nickname} 使绊子被抓包，自己的王牌反扣 ${loss} KPI。`,"caught");
      bossLog(to,`🚨 ${from.nickname} 派王牌给你使绊子被抓包了，你毫发无损。`,"caught",from.user_id,from.nickname);
      return {result:"caught",loss};
    }
    const loss=bossRnd(rng,12,20);to.kpi=Math.max(0,to.kpi-loss);to.stress+=8;
    bossLog(to,`🕳️ ${from.nickname} 派王牌给你的 ${to.ace.name} 使绊子，KPI -${loss}。点他名字可以反击。`,"attacked",from.user_id,from.nickname);
    bossLog(from,`🕳️ 你派王牌给 ${to.nickname} 的 ${to.ace.name} 使绊子，对方 KPI -${loss}。`,"attack");
    bossCheckBreak(to);
    return {result:"sabotaged",loss};
  }
  const gain=Math.min(to.kpi,bossRnd(rng,8,14));to.kpi-=gain;from.kpi+=gain;
  bossLog(to,`🏆 ${from.nickname} 把你王牌的 ${gain} 点 KPI 抢走了。点他名字可以反击。`,"attacked",from.user_id,from.nickname);
  bossLog(from,`🏆 你把 ${to.nickname} 的 ${gain} 点 KPI 抢到了自己王牌头上。`,"attack");
  return {result:"stolen",gain};
}
async function bossAccountFor(user){
  let doc=await db.getBossAccount(user.id);
  if(!doc)return null;
  let changed=bossTouch(doc);
  if(doc.nickname!==user.nickname){doc.nickname=user.nickname;changed=true;}
  // 邀请奖励（老板版独立发放，不占用炒股日的 invite_bonus_pending）
  const pending=user.boss_invite_pending||0;
  if(pending>0){doc.cash+=pending;changed=true;
    bossLog(doc,`🎁 好友邀请奖励到账，公司现金 +¥${pending.toLocaleString()}。`,"invite");
    await db.updateUserFields(user.id,{boss_invite_pending:0},{});
    user.boss_invite_pending=0;}
  if(changed)await db.putBossAccount(doc);
  return doc;
}
function publicBossAccount(user,doc){
  const now=bossNowMs();
  return {nickname:doc.nickname,ace:doc.ace,kpi:doc.kpi,stress:doc.stress,
    guard:Boolean(doc.guard),cash:Math.round(doc.cash||0),
    ap:doc.ap,apMax:BOSS_AP_MAX,
    nextApAt:doc.ap>=BOSS_AP_MAX?null:(doc.ap_updated_at||now)+BOSS_AP_REGEN_MS,
    breaks:doc.breaks||0,attacksMade:doc.attacks_made||0,
    attacksReceived:doc.attacks_received||0,
    season:{id:doc.season_id,startKpi:doc.season_start_kpi??doc.kpi,
      gain:doc.kpi-(doc.season_start_kpi??doc.kpi)},
    cooldowns:Object.fromEntries(Object.entries(doc.cooldowns||{})
      .filter(([,t])=>now-t<BOSS_ATTACK_CD_MS)
      .map(([k,t])=>[k,t+BOSS_ATTACK_CD_MS])),
    log:(doc.log||[]).slice(0,30),
    invite:{code:user.invite_code||null,count:user.invite_count||0,
      bonusPerInvite:BOSS_INVITE_CASH,maxInvites:INVITE_MAX,
      invitedBy:Boolean(user.invited_by)}};
}
function bossSeasonTitle(rank,gain,total,attacksReceived,maxAttacks){
  if(rank===1&&gain>0)return "卷王";
  if(rank<=3&&gain>0)return "卷王本王";
  if(rank===total&&gain<=0&&total>3)return "摸鱼王";
  if(attacksReceived>=3&&attacksReceived===maxAttacks)return "背锅侠";
  return "";
}
async function handleBossApi(req,res,url,parts){
  if(parts[1]!=="boss")return false;
  const route=parts.slice(2).join("/");
  await ensureDb();

  if(req.method==="GET"&&route==="leaderboard"){
    const type=url.searchParams.get("type")==="season"?"season":"total";
    const docs=await bossAdvanceAi();
    const sid=bossSeasonId();
    for(const d of docs){if(bossTouch(d))await db.putBossAccount(d);}
    const maxAttacks=Math.max(0,...docs.map(d=>d.attacks_received||0));
    const rows=docs.map(d=>({id:d.user_id,nickname:d.nickname+(d.ai?" 🤖":""),
      ai:Boolean(d.ai),aceName:d.ace.name,aceEmoji:d.ace.emoji,aceTrait:d.ace.trait,
      kpi:d.kpi,stress:d.stress,guard:Boolean(d.guard),cash:Math.round(d.cash||0),
      seasonGain:d.season_id===sid?d.kpi-(d.season_start_kpi??d.kpi):0,
      attacksReceived:d.attacks_received||0}));
    rows.sort((a,b)=>type==="season"
      ? b.seasonGain-a.seasonGain||b.kpi-a.kpi
      : b.kpi-a.kpi||b.cash-a.cash);
    sendJson(res,200,{type,seasonId:sid,serverNow:bossNowMs(),
      rules:{apMax:BOSS_AP_MAX,apRegenHours:2,attackCooldownHours:4},
      leaderboard:rows.slice(0,100).map((r,i)=>({rank:i+1,...r,
        title:type==="season"?bossSeasonTitle(i+1,r.seasonGain,rows.length,r.attacksReceived,maxAttacks):""}))});
    return true;
  }

  // 以下需要登录（复用赛马/炒股日 OTP 会话）
  if(req.method==="GET"&&route==="me"){
    const user=await authAccount(req);
    if(!user.invite_code){
      const code=randomBytes(4).toString("hex");
      await db.updateUserFields(user.id,{invite_code:code},{});
      user.invite_code=code;
    }
    await bossAdvanceAi();
    const doc=await bossAccountFor(user);
    sendJson(res,200,{user:publicUser(user),
      account:doc?publicBossAccount(user,doc):null,
      aces:BOSS_ACES,
      invite:{code:user.invite_code,count:user.invite_count||0,
        bonusPerInvite:BOSS_INVITE_CASH,maxInvites:INVITE_MAX}});
    return true;
  }

  if(req.method==="POST"&&route==="init"){
    const user=await authAccount(req);
    const body=await readJson(req).catch(()=>({}));
    let doc=await bossAccountFor(user);
    if(doc){sendJson(res,200,{account:publicBossAccount(user,doc)});return true;}
    const idx=Math.floor(Number(body.aceIndex));
    if(!Number.isInteger(idx)||idx<0||idx>=BOSS_ACES.length)
      throw httpErr(400,"请选择你的王牌员工");
    // 游客试玩衔接：试玩 KPI 折算为起始加成，上限 +10（防刷），起始 KPI 封顶 30
    let startKpi=20;
    if(Number.isFinite(+body.guestKpi))
      startKpi=20+Math.min(10,Math.max(0,Math.floor((+body.guestKpi-20)/5)));
    const now=bossNowMs();
    doc={user_id:user.id,nickname:user.nickname,ai:false,ace:{...BOSS_ACES[idx]},
      kpi:startKpi,stress:10,guard:false,guard_until:0,cash:0,
      ap:BOSS_AP_MAX,ap_updated_at:now,decay_at:now,cooldowns:{},log:[],
      breaks:0,attacks_made:0,attacks_received:0,total_actions:0,
      season_id:bossSeasonId(),season_start_kpi:startKpi,
      created_at:new Date(now).toISOString()};
    bossLog(doc,`👔 你锁定王牌：${doc.ace.emoji} ${doc.ace.name}（${doc.ace.trait}）。整局只能鞭策他一个。`,"info");
    // 邀请奖励：被邀请人 +5000 公司现金；邀请人同步 +5000（无老板账户则挂待发放）
    if(user.invited_by&&!user.boss_invite_claimed){
      doc.cash+=BOSS_INVITE_CASH;
      bossLog(doc,`🎁 好友邀请奖励：公司现金 +¥${BOSS_INVITE_CASH.toLocaleString()}。`,"invite");
      await db.updateUserFields(user.id,{boss_invite_claimed:true},{});
      const inviterBoss=await db.getBossAccount(user.invited_by);
      if(inviterBoss){inviterBoss.cash+=BOSS_INVITE_CASH;
        bossLog(inviterBoss,`🎁 你邀请的好友入驻竞技场，公司现金 +¥${BOSS_INVITE_CASH.toLocaleString()}。`,"invite");
        await db.putBossAccount(inviterBoss);}
      else await db.updateUserFields(user.invited_by,{},{boss_invite_pending:BOSS_INVITE_CASH});
    }
    await db.putBossAccount(doc);
    sendJson(res,200,{account:publicBossAccount(user,doc)});
    return true;
  }

  if(req.method==="POST"&&route==="act"){
    const user=await authAccount(req);
    const body=await readJson(req);
    const kind=body.kind;
    if(!["whip","rest","guard","sabotage","steal"].includes(kind))
      throw httpErr(400,"没有这个动作");
    await bossAdvanceAi();
    const doc=await bossAccountFor(user);
    if(!doc)throw httpErr(409,"先选你的王牌员工");
    if(doc.ap<=0){
      const waitMin=Math.max(1,Math.ceil(((doc.ap_updated_at||bossNowMs())+BOSS_AP_REGEN_MS-bossNowMs())/60000));
      throw httpErr(409,`行动力用完了，约 ${waitMin} 分钟后恢复 1 点`);
    }
    let target=null;
    if(kind==="sabotage"||kind==="steal"){
      const targetId=String(body.targetId||"");
      if(!targetId||targetId===user.id)throw httpErr(400,"请选择一个对手老板");
      target=await db.getBossAccount(targetId);
      if(!target)throw httpErr(404,"这个对手不在竞技场里");
      bossTouch(target);
      const last=(doc.cooldowns||{})[targetId]||0;
      if(bossNowMs()-last<BOSS_ATTACK_CD_MS){
        const waitMin=Math.ceil((last+BOSS_ATTACK_CD_MS-bossNowMs())/60000);
        throw httpErr(409,`刚对 ${target.nickname} 下过手，约 ${waitMin} 分钟后才能再打他`);
      }
    }
    if(kind==="guard"&&doc.guard)throw httpErr(409,"王牌已经有保护了");
    // 校验全过才扣行动力（服务端记账防刷）
    doc.ap-=1;doc.total_actions=(doc.total_actions||0)+1;
    if(doc.ap===BOSS_AP_MAX-1)doc.ap_updated_at=bossNowMs();
    let outcome=null;
    if(kind==="whip"){
      const g=bossRnd(Math.random,16,26)+doc.ace.skill;
      doc.kpi+=g;doc.cash+=g*100;
      doc.stress+=Math.max(8,24-doc.ace.grit*2);
      bossLog(doc,`🔥 你鞭策 ${doc.ace.name}：KPI +${g}，压力升到 ${doc.stress}，公司赚 ¥${(g*100).toLocaleString()}。`,"whip");
      bossCheckBreak(doc);outcome={result:"whipped",gain:g};
    }else if(kind==="rest"){
      doc.stress=Math.max(0,doc.stress-30);doc.kpi+=3;doc.cash+=300;
      bossLog(doc,`🧋 你请 ${doc.ace.name} 喝奶茶，压力降到 ${doc.stress}，KPI +3。`,"rest");
      outcome={result:"rested"};
    }else if(kind==="guard"){
      doc.guard=true;doc.guard_until=bossNowMs()+BOSS_GUARD_MS;
      bossLog(doc,`🛡️ 你给 ${doc.ace.name} 上了保护，24 小时内挡一次使绊子/抢夺。`,"guard");
      outcome={result:"guarded"};
    }else{
      doc.cooldowns=doc.cooldowns||{};
      doc.cooldowns[target.user_id]=bossNowMs();
      const force=DEV_ENDPOINTS&&(body.force==="caught"||body.force==="success")?body.force:null;
      outcome=bossAttack(doc,target,kind,Math.random,force);
      await db.putBossAccount(target);
    }
    await db.putBossAccount(doc);
    sendJson(res,200,{outcome,account:publicBossAccount(user,doc)});
    return true;
  }

  // Dev/test only: 调整时钟（验证行动力恢复/冷却/赛季滚动）
  if(DEV_ENDPOINTS&&req.method==="POST"&&route==="dev/set-time"){
    const body=await readJson(req);
    bossTimeOffsetMs=Number(body.offsetMs)||0;
    sendJson(res,200,{ok:true,serverNow:bossNowMs(),seasonId:bossSeasonId()});
    return true;
  }

  throw httpErr(404,"找不到这个接口");
}

// ---------- HTTP ----------
const clientHtml=await readFile(path.join(__dirname,"public","index.html"),"utf8").catch(()=>null);
const soloHtml=await readFile(path.join(__dirname,"public","solo.html"),"utf8").catch(()=>null);
const accountHtml=await readFile(path.join(__dirname,"public","account.html"),"utf8").catch(()=>null);
const stockHtml=await readFile(path.join(__dirname,"public","stock.html"),"utf8").catch(()=>null);
const bossHtml=await readFile(path.join(__dirname,"public","boss.html"),"utf8").catch(()=>null);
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
    if(req.method==="GET"&&(url.pathname==="/stock"||url.pathname==="/stock.html")){
      if(!stockHtml)throw httpErr(500,"炒股日文件缺失");
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
      return res.end(stockHtml);
    }
    if(req.method==="GET"&&(url.pathname==="/boss"||url.pathname==="/boss.html")){
      if(!bossHtml)throw httpErr(500,"老板模拟器文件缺失");
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
      return res.end(bossHtml);
    }
    if(req.method==="GET"&&url.pathname.startsWith("/race3d/"))return serveRace3d(req,res,url.pathname,url.searchParams.has("v"));
    if(req.method==="GET"&&url.pathname==="/health")return sendJson(res,200,{ok:true,rooms:rooms.size});
    if(parts[0]!=="api")throw httpErr(404,"找不到这个页面");
    if(await handleStockApi(req,res,url,parts))return;
    if(await handleBossApi(req,res,url,parts))return;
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

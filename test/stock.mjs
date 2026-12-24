// 炒股日 e2e: memory adapter + dev mail. Usage: node test/stock.mjs
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const PORT=3211,BASE=`http://127.0.0.1:${PORT}`;
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),"..");
const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
delete env.MONGODB_URI;delete env.MONGODB_DB;delete env.RESEND_API_KEY;
const server=spawn("node",["server.mjs"],{cwd:root,env});
let log="";server.stdout.on("data",d=>log+=d);server.stderr.on("data",d=>log+=d);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function assert(c,m){if(!c)throw new Error("ASSERT FAIL: "+m+"\n"+log);console.log("ok -",m)}
async function api(p,body,token){
  const headers={"content-type":"application/json"};
  if(token)headers.authorization="Bearer "+token;
  const r=await fetch(BASE+p,body?{method:"POST",headers,body:JSON.stringify(body)}:{headers});
  return{status:r.status,d:await r.json().catch(()=>({}))};
}
async function otpFor(email){
  for(let i=0;i<50;i++){
    const m=[...log.matchAll(new RegExp(`OTP for ${email.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}: (\\d{6})`,"g"))];
    if(m.length)return m[m.length-1][1];
    await sleep(100);
  }throw new Error("OTP not found "+email);
}
async function login(email,nickname,invite){
  await api("/api/auth/request-otp",{email});
  const code=await otpFor(email);
  const r=await api("/api/auth/verify-otp",{email,code,nickname,invite});
  assert(r.status===200&&r.d.token,"login "+email);
  return r.d;
}
// 把市场时钟拨到指定 tick（同一 cycle 内）
let curOffset=0;
async function setTick(target){
  const m=(await api("/api/stock/market")).d;
  curOffset+=(target-m.tick)*1000;
  await api("/api/stock/dev/set-time",{offsetMs:curOffset});
  const m2=(await api("/api/stock/market")).d;
  assert(Math.abs(m2.tick-target)<=1,`clock set to tick~${target} (got ${m2.tick} ${m2.phase})`);
  return m2;
}
try{
  for(let i=0;i<50;i++){try{const r=await fetch(BASE+"/health");if(r.ok)break}catch{}await sleep(100)}
  // 页面与市场
  const page=await (await fetch(BASE+"/stock")).text();
  assert(page.includes("stock-online-20261224")&&page.includes("不是投资建议"),"/stock page served with disclaimer");
  await setTick(60); // 上午盘可交易
  let m=(await api("/api/stock/market")).d;
  assert(m.stocks.length===24&&m.tradeable&&m.seed,"market: 24 stocks, tradeable, seed "+m.seed);
  const mAgain=(await api("/api/stock/market")).d;
  assert(mAgain.stocks[0].price===m.stocks[0].price||Math.abs(mAgain.tick-m.tick)<=1,"same market for everyone (deterministic)");

  // 用户A 注册（游客资产衔接上限）
  const A=await login("stock-a@test.dev","股民阿强");
  let r=await api("/api/stock/me",null,A.token);
  assert(r.d.account===null&&r.d.invite.code,"A: no stock account yet, invite code issued");
  const inviteCode=r.d.invite.code;
  r=await api("/api/stock/init",{guestEquity:999999},A.token);
  assert(r.d.account.cash===120000,"guest carry capped at 120000 (got "+r.d.account.cash+")");
  const cash0=r.d.account.cash;

  // 买入勾稽
  const code=m.stocks[0].code;
  r=await api("/api/stock/trade",{code,side:"buy",qty:100},A.token);
  assert(r.status===200&&r.d.account.holdings.length===1,"buy 100 "+code);
  const spent=cash0-r.d.account.cash;
  assert(Math.abs(spent-(r.d.trade.price*100+r.d.trade.fee))<2,"buy cash reconciles: spent "+spent);
  // 超买/超卖拒绝
  r=await api("/api/stock/trade",{code,side:"buy",qty:1000000},A.token);
  assert(r.status===400,"overbuy rejected");
  r=await api("/api/stock/trade",{code,side:"sell",qty:99999},A.token);
  assert(r.status===400,"oversell rejected");
  // 卖出
  r=await api("/api/stock/trade",{code,side:"sell",qty:100},A.token);
  assert(r.status===200&&r.d.account.holdings.length===0,"sell all, holdings empty");
  assert(Math.abs(r.d.account.equity-cash0)<cash0*0.01,"equity roughly preserved after round trip: "+r.d.account.equity);

  // 午休禁交易
  await setTick(140);
  r=await api("/api/stock/trade",{code,side:"buy",qty:100},A.token);
  assert(r.status===409&&/午休/.test(r.d.error),"lunch break trade blocked: "+r.d.error);
  await setTick(60);

  // 好友邀请：B 带邀请码注册，双方各 +5000
  const beforeA=(await api("/api/stock/me",null,A.token)).d.account.cash;
  const B=await login("stock-b@test.dev","股民小美",inviteCode);
  r=await api("/api/stock/init",{guestEquity:100000},B.token);
  assert(r.d.account.cash===105000,"invitee B gets +5000 (cash "+r.d.account.cash+")");
  r=await api("/api/stock/me",null,A.token);
  assert(r.d.account.cash===beforeA+5000,"inviter A gets +5000 (cash "+r.d.account.cash+")");
  assert(r.d.invite.count===1,"A invite count = 1");
  // 自邀无效：A 已有账号，再带自己码登录不重复发奖（老用户路径不触发）
  const cashA2=r.d.account.cash;
  await api("/api/auth/request-otp",{email:"stock-a@test.dev"});
  const codeA=await otpFor("stock-a@test.dev");
  await api("/api/auth/verify-otp",{email:"stock-a@test.dev",code:codeA,invite:inviteCode});
  r=await api("/api/stock/me",null,A.token);
  assert(r.d.account.cash===cashA2,"self-invite / re-login grants nothing");

  // 双榜
  r=await api("/api/stock/leaderboard?type=total");
  const names=r.d.leaderboard.map(x=>x.nickname);
  assert(names.includes("股民阿强")&&names.includes("股民小美"),"total leaderboard has A and B");
  assert(r.d.leaderboard[0].equity>=r.d.leaderboard[1].equity,"total sorted by equity");
  r=await api("/api/stock/leaderboard?type=season");
  assert(r.d.seasonId&&r.d.leaderboard.every(x=>typeof x.seasonRet==="number"),"season leaderboard with returns, season "+r.d.seasonId);
  assert(r.d.leaderboard[0].seasonRet>=r.d.leaderboard[1].seasonRet,"season sorted by return");

  // 赛季滚动：拨到下周一之后，seasonId 变化且起点快照重置
  const sidBefore=r.d.seasonId;
  curOffset+=8*24*3600e3; await api("/api/stock/dev/set-time",{offsetMs:curOffset});
  r=await api("/api/stock/me",null,A.token);
  assert(r.d.account.season.id!==sidBefore,"season rolled: "+sidBefore+" -> "+r.d.account.season.id);
  assert(Math.abs(r.d.account.season.ret)<0.001,"season return resets near 0 after rollover");
  curOffset=0; await api("/api/stock/dev/set-time",{offsetMs:0});

  // 未登录交易拒绝
  r=await api("/api/stock/trade",{code,side:"buy",qty:100});
  assert(r.status===401,"unauthenticated trade rejected");
  // 赛马不回归抽查
  r=await api("/api/leaderboard");
  assert(r.status===200&&Array.isArray(r.d.leaderboard),"race leaderboard still works");
  console.log("\nALL STOCK TESTS PASSED");
}finally{server.kill()}

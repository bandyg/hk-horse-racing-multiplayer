// 老板模拟器·KPI竞技场 e2e: memory adapter + dev mail. Usage: node test/boss.mjs
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const PORT=3213,BASE=`http://127.0.0.1:${PORT}`;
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
let offset=0;
async function jump(ms){offset+=ms;const r=await api("/api/boss/dev/set-time",{offsetMs:offset});
  assert(r.status===200,"clock jump +"+ms+"ms season="+r.d.seasonId);return r.d;}
try{
  for(let i=0;i<50;i++){try{const r=await fetch(BASE+"/health");if(r.ok)break}catch{}await sleep(100)}
  const page=await (await fetch(BASE+"/boss")).text();
  assert(page.includes("boss-online-20261224")&&page.includes("世界一个房"),"/boss page served");
  // 游客榜单不空（AI 陪跑）
  let r=await api("/api/boss/leaderboard?type=total");
  assert(r.d.leaderboard.length===7&&r.d.leaderboard.every(x=>x.ai),"AI bosses fill leaderboard (7)");
  const aiTarget=r.d.leaderboard[0];

  // A 注册建老板（游客衔接加成上限）
  const A=await login("boss-a@test.dev","老板阿强");
  r=await api("/api/boss/me",null,A.token);
  assert(r.d.account===null&&r.d.invite.code&&r.d.aces.length===5,"A: no boss account yet, invite+aces");
  const inviteCode=r.d.invite.code;
  r=await api("/api/boss/init",{aceIndex:4,guestKpi:9999},A.token);
  assert(r.d.account.kpi===30&&r.d.account.ap===6,"A init: guest carry capped kpi=30 ap=6 (got "+r.d.account.kpi+"/"+r.d.account.ap+")");
  const aId=(await api("/api/boss/leaderboard")).d.leaderboard.find(x=>x.nickname==="老板阿强").id;

  // 鞭策/安抚/保护
  r=await api("/api/boss/act",{kind:"whip"},A.token);
  assert(r.d.account.kpi>30&&r.d.account.ap===5&&r.d.account.cash>0,"A whip: kpi up ap-1 cash earned");
  const aKpiAfterWhip=r.d.account.kpi;
  r=await api("/api/boss/act",{kind:"guard"},A.token);
  assert(r.d.account.guard===true&&r.d.account.ap===4,"A guard on");

  // B 通过邀请注册，建老板得邀请现金，A 同步得奖
  const B=await login("boss-b@test.dev","老板小美",inviteCode);
  r=await api("/api/boss/init",{aceIndex:1},B.token);
  assert(r.d.account.cash===5000&&r.d.account.kpi===20,"B invite bonus cash=5000 (got "+r.d.account.cash+")");
  const bId=(await api("/api/boss/leaderboard")).d.leaderboard.find(x=>x.nickname==="老板小美").id;
  r=await api("/api/boss/me",null,A.token);
  assert(r.d.account.cash>=5000,"A inviter bonus credited (cash="+r.d.account.cash+")");

  // B 使绊子 A -> 被保护挡下，A 日志可见
  r=await api("/api/boss/act",{kind:"sabotage",targetId:aId,force:"success"},B.token);
  assert(r.d.outcome.result==="blocked","B sabotage blocked by A guard");
  r=await api("/api/boss/me",null,A.token);
  assert(r.d.account.kpi===aKpiAfterWhip&&r.d.account.guard===false
    &&r.d.account.log.some(l=>l.kind==="blocked"),"A guard consumed, kpi intact, log visible");
  // 同目标冷却
  r=await api("/api/boss/act",{kind:"steal",targetId:aId},B.token);
  assert(r.status===409&&/才能再打/.test(r.d.error),"attack cooldown enforced: "+r.d.error);
  // 跳 4 小时：冷却结束 + B 行动力恢复
  await jump(4*3600e3+60e3);
  r=await api("/api/boss/me",null,B.token);
  assert(r.d.account.ap===6,"B AP regenerated to cap (got "+r.d.account.ap+")");
  // B 抢 A 的 KPI
  const aBefore=(await api("/api/boss/me",null,A.token)).d.account.kpi;
  const bBefore=r.d.account.kpi;
  r=await api("/api/boss/act",{kind:"steal",targetId:aId},B.token);
  assert(r.d.outcome.result==="stolen"&&r.d.outcome.gain>=8&&r.d.outcome.gain<=14,
    "B steals KPI gain="+r.d.outcome.gain);
  assert(r.d.account.kpi===bBefore+r.d.outcome.gain,"B kpi increased by stolen amount");
  r=await api("/api/boss/me",null,A.token);
  assert(r.d.account.kpi===aBefore-(bBefore? (await api("/api/boss/me",null,B.token)).d.account.kpi-bBefore:0)
    &&r.d.account.log.some(l=>l.kind==="attacked"&&l.from_id===bId),
    "A sees attack log with attacker id (counterattack entry)");
  // A 反击使绊子被抓反扣
  const aKpiBeforeCaught=r.d.account.kpi;
  r=await api("/api/boss/act",{kind:"sabotage",targetId:bId,force:"caught"},A.token);
  assert(r.d.outcome.result==="caught"&&r.d.account.kpi===aKpiBeforeCaught-r.d.outcome.loss,
    "A sabotage caught, self penalty applied");
  // A 使绊子 AI 成功（冷却按目标独立）
  r=await api("/api/boss/act",{kind:"sabotage",targetId:aiTarget.id,force:"success"},A.token);
  assert(r.d.outcome.result==="sabotaged"||r.d.outcome.result==="blocked",
    "A can attack AI boss: "+r.d.outcome.result);
  // 行动力耗尽防刷
  for(let i=0;i<8;i++)await api("/api/boss/act",{kind:"rest"},B.token);
  r=await api("/api/boss/act",{kind:"rest"},B.token);
  assert(r.status===409&&/行动力/.test(r.d.error),"AP exhaustion blocked: "+r.d.error);
  // 未登录不能行动
  r=await api("/api/boss/act",{kind:"whip"});
  assert(r.status===401,"unauthenticated act rejected");
  // 双榜
  r=await api("/api/boss/leaderboard?type=total");
  assert(r.d.leaderboard.length===9&&r.d.leaderboard[0].kpi>=r.d.leaderboard[1].kpi,"total board sorted, 9 bosses");
  r=await api("/api/boss/leaderboard?type=season");
  assert(r.d.leaderboard.every(x=>typeof x.seasonGain==="number"),"season board has gains");
  const seasonBefore=r.d.seasonId;
  // 跳到下周：赛季滚动，增量重置
  await jump(7*24*3600e3);
  r=await api("/api/boss/me",null,A.token);
  assert(r.d.account.season.id!==seasonBefore&&r.d.account.season.gain===0,
    "season rolled: "+seasonBefore+" -> "+r.d.account.season.id+" gain reset");
  assert(r.d.account.ap===6&&r.d.account.stress===0,"AP full & stress decayed after a week");
  // 赛马/炒股不回归（接口层）
  r=await api("/api/leaderboard");
  assert(r.status===200,"race leaderboard ok");
  r=await api("/api/stock/market");
  assert(r.status===200&&r.d.stocks.length===24,"stock market ok");
  console.log("\nALL BOSS TESTS PASSED");
}catch(e){console.error(e);process.exitCode=1}
finally{server.kill()}

// 3D 比赛画面接入检查：多人 / solo / account 三入口 + 跳过 + 退出/结束 + WebGL 回退。
// 前置：主服务器已起（BET_SECONDS=6 RACE_SECONDS=8 SETTLE_SECONDS=30 PORT=3108）
//   node qa/race3d-check.mjs [baseUrl]
// account 入口会自起一台 dev 服务器（ENABLE_DEV_ENDPOINTS=1，OTP 打日志）。
import { chromium } from "../../node_modules/playwright/index.mjs";
import { spawn } from "node:child_process";
import path from "node:path";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const BASE = process.argv[2] || "http://127.0.0.1:3108";
const QA = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(QA, "..");
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m){ if(!c) throw new Error("ASSERT FAIL: "+m); console.log("ok -", m); }

async function snapCanvas(page,name){
  const url=await page.evaluate(()=>document.querySelector("#race3d canvas")?.toDataURL("image/png"));
  if(url) writeFileSync(path.join(QA,name),Buffer.from(url.split(",")[1],"base64"));
}
const browser = await chromium.launch();
const errors = [];
function watch(page, tag){
  page.on("console", m => { if(m.type()==="error") errors.push(tag+": "+m.text()); });
  page.on("pageerror", e => errors.push(tag+": "+String(e)));
}

// ---------- 1. 多人房间：开跑 3D + 名次一致 + 跳过 + 结束本局 + 退出 ----------
{
  const page = await browser.newPage({ viewport:{width:420,height:900} });
  watch(page,"multi");
  await page.goto(BASE, {waitUntil:"networkidle"});
  await page.fill("#nickname","阿强");
  await page.click('[data-testid="create"]');
  await page.waitForSelector("#screen-lobby:not([hidden])");
  const code=(await page.textContent("#lobby-code")).trim();
  await fetch(`${BASE}/api/rooms/${code}/join`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({nickname:"小美"})});
  await page.waitForFunction(()=>document.querySelector("#lobby-count").textContent.includes("2/8"));
  await page.click('[data-testid="start"]');
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="bet"]');
  await page.waitForSelector("#screen-race:not([hidden])",{timeout:20000});
  await page.waitForSelector("#race3d canvas",{timeout:15000});
  assert(await page.evaluate(()=>!document.querySelector("#race3d").hidden && document.querySelector("#track").hidden),
    "多人：开跑显示 3D 画布、2D 画布隐藏");
  await sleep(3000);
  await snapCanvas(page,"04-multi-3d-race.png");
  // 等动画自然结束（raceSeconds=8），核对 3D 冲线名次 == 服务器 order
  await page.waitForFunction(()=>window.__race3dFinalOrder,{timeout:20000});
  const [finalOrder, serverOrder] = await page.evaluate(()=>[window.__race3dFinalOrder, state.order]);
  assert(JSON.stringify(finalOrder)===JSON.stringify(serverOrder),
    `多人：3D 冲线名次 ${finalOrder} == 服务器名次 ${serverOrder}`);
  await page.waitForSelector("#screen-settle:not([hidden])",{timeout:20000});
  await page.screenshot({path:path.join(QA,"05-multi-settle.png"),fullPage:true});
  // 结束本局（房主）→ 回大厅
  await page.click("#btn-end");
  await page.click("#modal-ok");
  await page.waitForSelector("#screen-lobby:not([hidden])",{timeout:10000});
  assert(true,"多人：结束本局可用，回大厅");
  // 再开一局验证跳过按钮
  await page.click('[data-testid="start"]');
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-2"]');
  await page.click('[data-testid="bet"]');
  await page.waitForSelector("#race3d canvas",{timeout:25000});
  await page.click('[data-testid="skip"]');
  await page.waitForFunction(()=>document.querySelector("#commentary").textContent.includes("冲线"),{timeout:5000});
  assert(true,"多人：跳过动画可用");
  // 退出房间
  await page.click("#btn-leave");
  await page.click("#modal-ok");
  await page.waitForSelector("#screen-home:not([hidden])",{timeout:10000});
  assert(true,"多人：退出房间可用");
  await page.close();
}

// ---------- 2. solo：开跑 3D + 跳过 → 结算 ----------
{
  const page = await browser.newPage({ viewport:{width:420,height:900} });
  watch(page,"solo");
  await page.goto(BASE+"/solo?seed=119563",{waitUntil:"networkidle"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await page.waitForSelector("#race3d canvas",{timeout:20000});
  assert(await page.evaluate(()=>!document.querySelector("#race3d").hidden),"solo：开跑显示 3D");
  await sleep(300);
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await snapCanvas(page,"06-solo-3d-race.png");
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  const finalOrder = await page.evaluate(()=>window.__race3dFinalOrder);
  assert(Array.isArray(finalOrder)&&finalOrder.length===8,"solo：跳过后进结算，3D 名次已定 "+finalOrder);
  await page.close();
}

// ---------- 3. account：登录 → 下注 → 3D → 结果 ----------
{
  const PORT=3211, ABASE=`http://127.0.0.1:${PORT}`;
  const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
  delete env.MONGODB_URI; delete env.MONGODB_DB; delete env.RESEND_API_KEY;
  const server=spawn("node",["server.mjs"],{cwd:ROOT,env});
  let log=""; server.stdout.on("data",d=>log+=d); server.stderr.on("data",d=>log+=d);
  try{
    for(let i=0;i<50;i++){ try{ const r=await fetch(ABASE+"/health"); if(r.ok) break; }catch(e){} await sleep(200); }
    const page=await browser.newPage({viewport:{width:420,height:900}});
    watch(page,"account");
    await page.goto(ABASE+"/account",{waitUntil:"networkidle"});
    await page.fill("#email","qa@example.com");
    await page.click("#btn-otp");
    await page.waitForSelector("#otp-box:not([hidden])");
    let otp=null;
    for(let i=0;i<50&&!otp;i++){ const m=[...log.matchAll(/OTP for qa@example\.com: (\d{6})/g)]; if(m.length) otp=m[m.length-1][1]; await sleep(200); }
    assert(otp,"account：拿到 dev OTP");
    await page.fill("#code",otp);
    await page.click("#btn-login");
    await page.waitForSelector("#nickname-box:not([hidden])",{timeout:10000});
    await page.fill("#nickname","阿强");
    await page.click("#btn-login");
    await page.waitForSelector("#screen-home:not([hidden])",{timeout:10000});
    await page.click("#btn-start");
    await page.waitForSelector("#screen-bet:not([hidden])");
    await page.click('.horse[data-no="1"]');
    await page.click("#btn-bet");
    await page.waitForSelector("#race3d canvas",{timeout:20000});
    assert(await page.evaluate(()=>!document.querySelector("#race3d").hidden),"account：下注后先播 3D 比赛");
    await sleep(300);
    await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
    await snapCanvas(page,"07-account-3d-race.png");
    await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
    assert(true,"account：跳过后显示结果");
    await page.close();
  } finally { server.kill(); }
}

// ---------- 4. WebGL 不可用 → 回退 2D（solo） ----------
{
  const page=await browser.newPage({viewport:{width:420,height:900}});
  watch(page,"fallback");
  await page.addInitScript(()=>{
    const orig=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...rest){
      if(type==="webgl"||type==="webgl2"||type==="experimental-webgl") return null;
      return orig.call(this,type,...rest);
    };
  });
  await page.goto(BASE+"/solo?seed=42",{waitUntil:"networkidle"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await page.waitForSelector("#screen-race:not([hidden])");
  await sleep(1500);
  assert(await page.evaluate(()=>!document.querySelector("#track").hidden && document.querySelector("#race3d").hidden),
    "回退：WebGL 不可用时显示 2D 画布");
  await page.screenshot({path:path.join(QA,"08-fallback-2d.png"),fullPage:true});
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  assert(true,"回退：2D 跳过后进结算");
  await page.close();
}

await browser.close();
console.log("console errors:", errors.length? errors : "none");
if(errors.length) process.exit(1);
console.log("ALL RACE3D CHECKS PASSED");

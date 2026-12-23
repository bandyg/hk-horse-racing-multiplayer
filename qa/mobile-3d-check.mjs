// mobile-3d-fix-20261223b 验证：手机视口三入口 3D + 慢网快速下注等待加载后播 3D
// + WebGL 不可用回退提示可见 + reduced-motion 仍播 3D。
// 前置：主服务器已起（BET_SECONDS=6 RACE_SECONDS=12 SETTLE_SECONDS=30 PORT=3108）
//   node qa/mobile-3d-check.mjs [baseUrl]
import { chromium } from "../../node_modules/playwright/index.mjs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const BASE = process.argv[2] || "http://127.0.0.1:3108";
const QA = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(QA, "..");
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m){ if(!c) throw new Error("ASSERT FAIL: "+m); console.log("ok -", m); }
const browser = await chromium.launch();
const errors = [];
function watch(page, tag){
  page.on("console", m => { if(m.type()==="error") errors.push(tag+": "+m.text()); });
  page.on("pageerror", e => errors.push(tag+": "+String(e)));
}
const MOBILE = { viewport:{width:390,height:844}, isMobile:true, hasTouch:true,
  userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" };
async function assert3D(page, tag, shot){
  await page.waitForSelector("#race3d canvas",{timeout:30000});
  const r = await page.evaluate(()=>({
    race3dHidden:document.querySelector("#race3d").hidden,
    trackHidden:document.querySelector("#track").hidden,
    noteHidden:document.querySelector("#race3d-note").hidden,
    loader:window.Race3DLoader.state, pct:window.Race3DLoader.pct }));
  console.log(tag, JSON.stringify(r));
  assert(!r.race3dHidden && r.trackHidden && r.noteHidden && r.loader==="ready",
    `${tag}：手机视口开跑显示 3D、无回退提示、加载器 ready`);
  await sleep(2500);
  await page.screenshot({path:path.join(QA,shot)});
}

// ---------- 1. solo 慢网 + 快速下注：应看到加载等待，随后播 3D（不是 2D） ----------
{
  const ctx = await browser.newContext(MOBILE);
  const page = await ctx.newPage(); watch(page,"solo-slow");
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  // 约 1.6Mbps 下行：2.2MB(gzip) 资产约需 11 秒，远超旧逻辑 3 秒静默回退窗口
  await cdp.send("Network.emulateNetworkConditions",
    {offline:false, latency:150, downloadThroughput:200*1024, uploadThroughput:100*1024});
  await page.goto(BASE+"/solo?seed=119563",{waitUntil:"domcontentloaded"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');   // 资产远未就绪就开跑
  await page.waitForSelector("#screen-race:not([hidden])");
  await sleep(800);
  const loading = await page.evaluate(()=>({
    text:document.querySelector("#race3d").textContent,
    trackHidden:document.querySelector("#track").hidden,
    pct:window.Race3DLoader.pct }));
  console.log("solo-slow loading:", JSON.stringify(loading));
  assert(loading.trackHidden && /3D 赛场加载中/.test(loading.text),
    "solo 慢网：开跑先显示 3D 加载进度，不静默回退 2D");
  await page.screenshot({path:path.join(QA,"13-solo-slow-loading.png")});
  await assert3D(page,"solo 慢网","14-solo-mobile-3d.png");
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  assert(true,"solo 慢网：3D 播完/跳过后进结算");
  await ctx.close();
}

// ---------- 2. 多人手机视口 ----------
{
  const ctx = await browser.newContext(MOBILE);
  const page = await ctx.newPage(); watch(page,"multi");
  await page.goto(BASE,{waitUntil:"domcontentloaded"});
  await page.fill("#nickname","阿强");
  await page.click('[data-testid="create"]');
  await page.waitForSelector("#screen-lobby:not([hidden])");
  const code=(await page.textContent("#lobby-code")).trim();
  await fetch(`${BASE}/api/rooms/${code}/join`,{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify({nickname:"小美"})});
  await page.waitForFunction(()=>document.querySelector("#lobby-count").textContent.includes("2/8"));
  await page.click('[data-testid="start"]');
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="bet"]');
  await assert3D(page,"多人","15-multi-mobile-3d.png");
  await page.waitForSelector("#screen-settle:not([hidden])",{timeout:30000});
  assert(true,"多人：3D 播完正常结算（等待未误结算）");
  await ctx.close();
}

// ---------- 3. account 手机视口（dev 服务器） ----------
{
  const PORT=3212, ABASE=`http://127.0.0.1:${PORT}`;
  const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
  delete env.MONGODB_URI; delete env.MONGODB_DB; delete env.RESEND_API_KEY;
  const server=spawn("node",["server.mjs"],{cwd:ROOT,env});
  let log=""; server.stdout.on("data",d=>log+=d); server.stderr.on("data",d=>log+=d);
  try{
    for(let i=0;i<50;i++){ try{ const r=await fetch(ABASE+"/health"); if(r.ok) break; }catch(e){} await sleep(200); }
    const ctx = await browser.newContext(MOBILE);
    const page = await ctx.newPage(); watch(page,"account");
    await page.goto(ABASE+"/account",{waitUntil:"domcontentloaded"});
    await page.fill("#email","qa@example.com");
    await page.click("#btn-otp");
    await page.waitForSelector("#otp-box:not([hidden])");
    let otp=null;
    for(let i=0;i<50&&!otp;i++){ const m=[...log.matchAll(/OTP for qa@example\.com: (\d{6})/g)];
      if(m.length) otp=m[m.length-1][1]; await sleep(200); }
    assert(otp,"account：拿到 dev OTP");
    await page.fill("#code",otp); await page.click("#btn-login");
    await page.waitForSelector("#nickname-box:not([hidden])",{timeout:10000});
    await page.fill("#nickname","阿强"); await page.click("#btn-login");
    await page.waitForSelector("#screen-home:not([hidden])",{timeout:10000});
    await page.click("#btn-start");
    await page.waitForSelector("#screen-bet:not([hidden])");
    await page.click('.horse[data-no="1"]');
    await page.click("#btn-bet");
    await assert3D(page,"account","16-account-mobile-3d.png");
    await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
    await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
    assert(true,"account：跳过后显示结果");
    await ctx.close();
  } finally { server.kill(); }
}

// ---------- 4. WebGL 不可用 → 回退 2D 且原因提示可见 ----------
{
  const ctx = await browser.newContext(MOBILE);
  const page = await ctx.newPage(); watch(page,"fallback");
  await page.addInitScript(()=>{
    const orig=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...rest){
      if(type==="webgl"||type==="webgl2"||type==="experimental-webgl") return null;
      return orig.call(this,type,...rest);
    };
  });
  await page.goto(BASE+"/solo?seed=42",{waitUntil:"domcontentloaded"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await page.waitForSelector("#race3d-note:not([hidden])",{timeout:30000});
  const note = await page.textContent("#race3d-note");
  console.log("fallback note:", note);
  assert(/3D 画面没加载出来/.test(note) && /WebGL/.test(note),
    "回退：原因提示可见（不再静默）");
  assert(await page.evaluate(()=>!document.querySelector("#track").hidden),
    "回退：显示 2D 画布");
  await page.screenshot({path:path.join(QA,"17-fallback-note.png")});
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  assert(true,"回退：2D 跳过后进结算");
  await ctx.close();
}

// ---------- 5. reduced-motion 仍播 3D ----------
{
  const ctx = await browser.newContext({...MOBILE, reducedMotion:"reduce"});
  const page = await ctx.newPage(); watch(page,"reduced");
  await page.goto(BASE+"/solo?seed=42",{waitUntil:"domcontentloaded"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await assert3D(page,"reduced-motion","18-reduced-mobile-3d.png");
  await ctx.close();
}

await browser.close();
console.log("console errors:", errors.length? errors : "none");
if(errors.length) process.exit(1);
console.log("ALL MOBILE 3D CHECKS PASSED");

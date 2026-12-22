// layout-fix-20261223 验证：3D 模式下 2D canvas 不得占位（solo 曾缺 [hidden] 规则，
// canvas{display:block} 覆盖 hidden 属性 → 一大块深绿空白把 3D 挤到折叠线下）。
// 前置：主服务器已起（BET_SECONDS=6 RACE_SECONDS=30 SETTLE_SECONDS=30 PORT=3108）
//   node qa/layout-fix-check.mjs [baseUrl]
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
// 3D 模式布局断言：2D canvas 计算样式 display:none 且高度 0；3D 画布完整落在视口内（不滚动）
async function assert3DLayout(page, tag){
  const r = await page.evaluate(() => {
    const track = document.querySelector("#track");
    const c3 = document.querySelector("#race3d canvas");
    const tr = track.getBoundingClientRect(), cr = c3.getBoundingClientRect();
    return { trackDisplay: getComputedStyle(track).display, trackH: tr.height,
             cTop: cr.top, cBottom: cr.bottom, cH: cr.height, vh: innerHeight, scrollY };
  });
  console.log(tag, JSON.stringify(r));
  assert(r.trackDisplay === "none" && r.trackH === 0, `${tag}：2D canvas 已折叠（display:none, 高度0）`);
  assert(r.cH > 100 && r.cTop >= 0 && r.cBottom <= r.vh,
    `${tag}：3D 画布完整在视口内（top=${Math.round(r.cTop)} bottom=${Math.round(r.cBottom)} vh=${r.vh}，无需滚动）`);
}

// ---------- solo ----------
{
  const page = await browser.newPage({ viewport:{width:420,height:900} });
  watch(page,"solo");
  await page.addInitScript(()=>{window.requestAnimationFrame=()=>0;});
  await page.goto(BASE+"/solo?seed=119563",{waitUntil:"networkidle"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await page.waitForFunction(()=>{const c=document.querySelector("#race3d canvas");return c&&c.getBoundingClientRect().height>100;},null,{timeout:20000,polling:200});
  await sleep(300);
  await page.screenshot({path:path.join(QA,"09-solo-3d-layout.png")});
  await assert3DLayout(page,"solo");
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  assert(true,"solo：跳过后进结算");
  await page.close();
}

// ---------- 多人 ----------
{
  const page = await browser.newPage({ viewport:{width:420,height:900} });
  watch(page,"multi");
  await page.addInitScript(()=>{window.requestAnimationFrame=()=>0;});
  await page.goto(BASE,{waitUntil:"networkidle"});
  await page.fill("#nickname","阿强");
  await page.click('[data-testid="create"]');
  await page.waitForSelector("#screen-lobby:not([hidden])");
  const code=(await page.textContent("#lobby-code")).trim();
  await fetch(`${BASE}/api/rooms/${code}/join`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({nickname:"小美"})});
  await page.waitForFunction(()=>document.querySelector("#lobby-count").textContent.includes("2/8"),null,{polling:200});
  await page.click('[data-testid="start"]');
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="bet"]');
  await page.waitForFunction(()=>{const c=document.querySelector("#race3d canvas");return c&&c.getBoundingClientRect().height>100;},null,{timeout:25000,polling:200});
  await sleep(300);
  await page.screenshot({path:path.join(QA,"10-multi-3d-layout.png")});
  await assert3DLayout(page,"多人");
  await page.close();
}

// ---------- account（自起 dev 服务器） ----------
{
  const PORT=3212, ABASE=`http://127.0.0.1:${PORT}`;
  const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
  delete env.MONGODB_URI; delete env.MONGODB_DB; delete env.RESEND_API_KEY;
  const server=spawn("node",["server.mjs"],{cwd:ROOT,env});
  let log=""; server.stdout.on("data",d=>log+=d); server.stderr.on("data",d=>log+=d);
  try{
    for(let i=0;i<50;i++){ try{ const r=await fetch(ABASE+"/health"); if(r.ok) break; }catch(e){} await sleep(200); }
    const page=await browser.newPage({viewport:{width:420,height:900}});
    watch(page,"account");
    await page.addInitScript(()=>{window.requestAnimationFrame=()=>0;});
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
    await page.waitForFunction(()=>{const c=document.querySelector("#race3d canvas");return c&&c.getBoundingClientRect().height>100;},null,{timeout:20000,polling:200});
    await sleep(300);
    await page.screenshot({path:path.join(QA,"11-account-3d-layout.png")});
    await assert3DLayout(page,"account");
    await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
    await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
    assert(true,"account：跳过后显示结果");
    await page.close();
  } finally { server.kill(); }
}

// ---------- WebGL 禁用 → 2D 回退（solo） ----------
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
  const r=await page.evaluate(()=>{
    const t=document.querySelector("#track"), d=document.querySelector("#race3d");
    const tr=t.getBoundingClientRect();
    return {trackDisplay:getComputedStyle(t).display, trackH:tr.height, top:tr.top, bottom:tr.bottom,
            race3dDisplay:getComputedStyle(d).display, vh:innerHeight};
  });
  console.log("fallback",JSON.stringify(r));
  assert(r.trackDisplay!=="none" && r.trackH>100 && r.top>=0 && r.bottom<=r.vh,
    "回退：2D 画布完整显示在视口内");
  assert(r.race3dDisplay==="none","回退：3D 容器已折叠");
  await page.screenshot({path:path.join(QA,"12-fallback-2d-layout.png")});
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  assert(true,"回退：2D 跳过后进结算");
  await page.close();
}

await browser.close();
console.log("console errors:", errors.length? errors : "none");
if(errors.length) process.exit(1);
console.log("ALL LAYOUT-FIX CHECKS PASSED");

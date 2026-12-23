// real-race-process-20261223c 验证：
// 2D/3D 共用同一条进程曲线（排位先后一致）、每场进程不同、
// 冲线名次 == order、多人两客户端同一进程、解说与真实排位同步。
// 前置：主服务器已起（BET_SECONDS=6 RACE_SECONDS=14 SETTLE_SECONDS=30 PORT=3108）
//   node qa/race-process-check.mjs [baseUrl]
import { chromium } from "../../node_modules/playwright/index.mjs";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { processStandings } from "../public/race3d/race-process.js";
const BASE = process.argv[2] || "http://127.0.0.1:3108";
const QA = path.dirname(fileURLToPath(import.meta.url));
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
const report = { seeds:{}, multi:null };

async function playSolo(seed, {webglOff=false, shot=null}={}){
  const ctx = await browser.newContext(MOBILE);
  const page = await ctx.newPage(); watch(page, "solo-"+seed+(webglOff?"-2d":"-3d"));
  if(webglOff) await page.addInitScript(()=>{
    const orig=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...rest){
      if(type==="webgl"||type==="webgl2"||type==="experimental-webgl") return null;
      return orig.call(this,type,...rest);
    };
  });
  await page.goto(BASE+"/solo?seed="+seed,{waitUntil:"domcontentloaded"});
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-1"]');
  await page.click('[data-testid="confirm"]');
  await page.waitForSelector("#screen-race:not([hidden])");
  if(webglOff){
    await page.waitForSelector("#race3d-note:not([hidden])",{timeout:30000});
    assert(await page.evaluate(()=>!document.querySelector("#track").hidden),
      `seed=${seed} 2D 回退画布可见且有原因提示`);
  }else{
    await page.waitForSelector("#race3d canvas",{timeout:30000});
  }
  await sleep(1400); // 3D 已开跑、未冲线时采样中段排位
  const mid = await page.evaluate(()=>({
    process: window.__raceProcess,
    standings3d: window.__race3dStandings||null,
    standings2d: window.__race2dStandings||null,
    commentary: document.querySelector("#commentary").textContent,
    rankPlate: document.querySelector("#race3d")?.textContent||"",
  }));
  if(shot) await page.screenshot({path:path.join(QA,shot)});
  await page.evaluate(()=>document.querySelector('[data-testid="skip"]').click());
  await page.waitForSelector("#screen-result:not([hidden])",{timeout:10000});
  const fin = await page.evaluate(()=>({
    final3d: window.__race3dFinalOrder||null,
    final2d: window.__race2dStandings||null,
    process: window.__raceProcess,
  }));
  await ctx.close();
  return {mid, fin};
}

// ---------- 1. 三场不同种子（3D）：进程 visibly 不同 + 终点名次 == order ----------
const leadersAt = {};
for(const [seed,shot] of [[119563,"19-process-seed119563.png"],[42,"20-process-seed42.png"],[777,"21-process-seed777.png"]]){
  const {mid, fin} = await playSolo(seed,{shot});
  const p = fin.process;
  assert(p && p.positions && p.version==="20261223c", `seed=${seed} 3D 拿到共享进程曲线`);
  assert(JSON.stringify(fin.final3d)===JSON.stringify(p.order),
    `seed=${seed} 3D 冲线名次 == order (${p.order.join("-")})`);
  // 页面实时名次牌/解说与进程在中段的真实排位一致（领跑马出现在解说里）
  const leader = mid.standings3d?.[0];
  assert(leader && mid.commentary.includes(leader+" 号"),
    `seed=${seed} 解说与真实排位同步（领跑 ${leader} 号，解说：${mid.commentary}）`);
  assert(mid.rankPlate.includes(leader+"号"), `seed=${seed} 实时名次牌领跑与画面一致`);
  leadersAt[seed] = [0.2,0.5,0.8].map(t=>processStandings(p,t)[0]);
  report.seeds[seed] = {order:p.order, leaders:leadersAt[seed],
    standingsMid:processStandings(p,0.5), processSeed:p.seed};
  console.log(`seed=${seed} order=${p.order.join("-")} leaders@.2/.5/.8=${leadersAt[seed].join("/")}`);
}
const distinctProcesses = new Set(Object.values(report.seeds).map(s=>s.standingsMid.join("-")));
assert(distinctProcesses.size===3, "三场不同种子中段排位互不相同（进程 visibly 不同）");

// ---------- 2. 同种子 2D 回退：与 3D 同一条曲线、同一排位序列 ----------
{
  const {mid, fin} = await playSolo(119563,{webglOff:true,shot:"22-process-2d-same-seed.png"});
  const p2 = fin.process;
  const {fin:fin3} = await playSolo(119563,{});
  assert(JSON.stringify(p2.positions)===JSON.stringify(fin3.process.positions),
    "同种子 2D 与 3D 位置曲线逐点完全相同");
  for(const t of [0.1,0.25,0.4,0.55,0.7,0.85,1]){
    assert(JSON.stringify(processStandings(p2,t))===JSON.stringify(processStandings(fin3.process,t)),
      `t=${t} 2D/3D 排位先后一致：${processStandings(p2,t).join("-")}`);
  }
  assert(JSON.stringify(fin.final2d)===JSON.stringify(p2.order),
    "2D 冲线名次 == order");
  const leader = mid.standings2d?.[0];
  assert(leader && mid.commentary.includes(leader+" 号"),
    `2D 解说与真实排位同步（领跑 ${leader} 号）`);
}

// ---------- 3. 多人两客户端：服务器下发同一进程 ----------
{
  const ctxA = await browser.newContext(MOBILE);
  const ctxB = await browser.newContext(MOBILE);
  const a = await ctxA.newPage(); watch(a,"multi-a");
  const b = await ctxB.newPage(); watch(b,"multi-b");
  await a.goto(BASE,{waitUntil:"domcontentloaded"});
  await a.fill("#nickname","阿强");
  await a.click('[data-testid="create"]');
  await a.waitForSelector("#screen-lobby:not([hidden])");
  const code=(await a.textContent("#lobby-code")).trim();
  await b.goto(BASE,{waitUntil:"domcontentloaded"});
  await b.fill("#nickname","小美");
  await b.fill("#join-code",code);
  await b.click('[data-testid="join"]');
  await b.waitForSelector("#screen-lobby:not([hidden])");
  await a.waitForFunction(()=>document.querySelector("#lobby-count").textContent.includes("2/8"));
  await a.click('[data-testid="start"]');
  await a.waitForSelector("#screen-bet:not([hidden])");
  await b.waitForSelector("#screen-bet:not([hidden])");
  await a.click('[data-testid="horse-1"]'); await a.click('[data-testid="bet"]');
  await b.click('[data-testid="horse-2"]'); await b.click('[data-testid="bet"]');
  await a.waitForSelector("#race3d canvas",{timeout:30000});
  await b.waitForSelector("#race3d canvas",{timeout:30000});
  await sleep(1200);
  const pa = await a.evaluate(()=>window.__raceProcess);
  const pb = await b.evaluate(()=>window.__raceProcess);
  assert(pa && pb && JSON.stringify(pa.positions)===JSON.stringify(pb.positions),
    "多人两客户端拿到同一条服务器进程曲线");
  assert(JSON.stringify(processStandings(pa,1))===JSON.stringify(pa.order),
    "多人进程终点名次 == 服务器 order");
  await a.screenshot({path:path.join(QA,"23-process-multi-mobile.png")});
  report.multi = {order:pa.order, leaders:[0.2,0.5,0.8].map(t=>processStandings(pa,t)[0])};
  await a.waitForSelector("#screen-settle:not([hidden])",{timeout:30000});
  assert(true,"多人 3D 播完正常结算");
  await ctxA.close(); await ctxB.close();
}

fs.writeFileSync(path.join(QA,"race-process-report.json"), JSON.stringify(report,null,2));
await browser.close();
console.log("console errors:", errors.length? errors : "none");
if(errors.length) process.exit(1);
console.log("ALL RACE PROCESS CHECKS PASSED");

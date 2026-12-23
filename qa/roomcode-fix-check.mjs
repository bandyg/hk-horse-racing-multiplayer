// roomcode-null-fix-20261223d 回归：
// 1) 退出房间后延迟返回的轮询响应不得复活房间 UI（原 bug：session=null 的大厅，
//    点开始弹 "Cannot read properties of null (reading 'roomCode')"）
// 2) 房间失效（服务器重启/房间被删）→ 回首页 + 中文提示，之后能重新建房（轮询重启）
// 3) 多人全流程 5 场 → 结算 → 决赛 → 再来一局 → 结束本局 → 退出
// 4) 比赛进行中退出 + 延迟轮询 → 仍停在首页
// 前置：BET_SECONDS=3 RACE_SECONDS=3 SETTLE_SECONDS=2 PORT=3111 node server.mjs
//   node qa/roomcode-fix-check.mjs [baseUrl]
import { chromium } from "../../node_modules/playwright/index.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const BASE = process.argv[2] || "http://127.0.0.1:3111";
const QA = path.dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(c, m){ if(!c) throw new Error("ASSERT FAIL: "+m); console.log("ok -", m); }
const browser = await chromium.launch();
const errors = [];
function watch(page, tag){
  page.on("console", m => { if(m.type()!=="error") return;
    if(tag==="room-gone" && /404/.test(m.text())) return; // 模拟房间失效的预期 404
    errors.push(tag+": "+m.text()); });
  page.on("pageerror", e => errors.push(tag+": "+String(e)));
}
async function newPage(tag){
  const ctx = await browser.newContext({ viewport:{width:420,height:900} });
  const page = await ctx.newPage(); watch(page, tag); return page;
}
async function createRoom(page, name){
  await page.goto(BASE+"/", {waitUntil:"domcontentloaded"});
  await page.fill("#nickname", name);
  await page.click("#btn-create");
  await page.waitForSelector("#screen-lobby:not([hidden])");
  return (await page.textContent("#lobby-code")).trim();
}
async function leave(page){
  await page.click("#btn-leave");
  await page.waitForSelector("#modal:not([hidden])");
  await page.click("#modal-ok");
  await page.waitForSelector("#screen-home:not([hidden])");
}
const visible = (page, sel) => page.evaluate(s => !document.querySelector(s).hidden, sel);
const errText = page => page.evaluate(() => document.querySelector("#err-text").textContent);

/* 1) 延迟轮询复活 */
{
  const page = await newPage("delayed-poll");
  let delay = false;
  await page.route("**/api/rooms/*/state*", async route => {
    const resp = await route.fetch(); const body = await resp.text();
    if (delay) await sleep(2500);
    await route.fulfill({ response: resp, body });
  });
  await createRoom(page, "阿强");
  delay = true; await sleep(700);           // 一轮 poll 在途且被延迟
  await leave(page);
  await sleep(3200);                        // 延迟响应回来
  assert(await visible(page, "#screen-home"), "退出后延迟轮询不复活房间，停在首页");
  assert(!(await visible(page, "#screen-lobby")), "大厅未被复活");
  assert(!/Cannot read|roomCode/.test(await errText(page)), "无英文原始报错: "+await errText(page));
  await page.screenshot({path:path.join(QA,"24-roomcode-leave-home.png")});
  await page.context().close();
}

/* 2) 房间失效 → 首页中文提示 → 可重新建房 */
{
  const page = await newPage("room-gone");
  let gone = false;
  await page.route("**/api/rooms/*/state*", async route => {
    if (gone) return route.fulfill({status:404, contentType:"application/json",
      body: JSON.stringify({error:"找不到这个房间"})});
    return route.continue();
  });
  await createRoom(page, "阿强");
  gone = true;
  await page.waitForSelector("#screen-home:not([hidden])", {timeout:10000});
  assert(/找不到这个房间/.test(await errText(page)), "房间失效回首页并中文提示: "+await errText(page));
  gone = false;
  await page.fill("#nickname", "阿强");
  await page.click("#btn-create");
  await page.waitForSelector("#screen-lobby:not([hidden])");
  assert(true, "失效后可重新创建房间（轮询已重启）");
  await leave(page);
  await page.context().close();
}

/* 3) 全流程 5 场 + 再来一局 + 结束本局 + 退出 */
{
  const page = await newPage("full-flow");
  const code = await createRoom(page, "阿强");
  const j = await fetch(BASE+"/api/rooms/"+code+"/join", {method:"POST",
    headers:{"content-type":"application/json"}, body:JSON.stringify({nickname:"小美"})});
  assert(j.ok, "第二位玩家加入");
  await page.click("#btn-start");
  for (let race=0; race<5; race++){
    await page.waitForSelector("#screen-bet:not([hidden])", {timeout:15000});
    await page.click('[data-testid="horse-1"]');
    await page.click("#btn-bet");
    await page.waitForSelector("#screen-race:not([hidden])", {timeout:15000});
    await page.evaluate(()=>document.querySelector("#btn-skip").click());
    if (race<4){
      await page.waitForSelector("#screen-settle:not([hidden])", {timeout:15000});
      await page.click("#btn-next");
    }
  }
  await page.waitForSelector("#screen-final:not([hidden])", {timeout:15000});
  assert(true, "5 场打完进决赛排名");
  await page.screenshot({path:path.join(QA,"25-roomcode-final.png")});
  await page.click("#btn-rematch");
  await page.waitForSelector("#screen-bet:not([hidden])", {timeout:15000});
  assert(true, "再来一局进下注");
  await page.click("#btn-end");
  await page.waitForSelector("#modal:not([hidden])");
  await page.click("#modal-ok");
  await page.waitForSelector("#screen-lobby:not([hidden])", {timeout:15000});
  assert(true, "结束本局回大厅");
  await leave(page);
  assert(true, "退出房间回首页");
  await page.context().close();
}

/* 4) 比赛进行中退出 + 延迟轮询 */
{
  const page = await newPage("leave-mid-race");
  let delay = false;
  await page.route("**/api/rooms/*/state*", async route => {
    const resp = await route.fetch(); const body = await resp.text();
    if (delay) await sleep(2500);
    await route.fulfill({ response: resp, body });
  });
  await createRoom(page, "阿强");
  await page.click("#btn-start");
  await page.waitForSelector("#screen-bet:not([hidden])");
  await page.click('[data-testid="horse-2"]');
  await page.click("#btn-bet");
  await page.waitForSelector("#screen-race:not([hidden])", {timeout:15000});
  delay = true; await sleep(700);
  await leave(page);
  await sleep(3200);
  assert(await visible(page, "#screen-home"), "比赛中退出后延迟轮询不复活，停在首页");
  assert(!/Cannot read|roomCode/.test(await errText(page)), "无英文原始报错");
  await page.context().close();
}

assert(errors.length===0, "console 零错误"+(errors.length?": "+errors.join(" | "):""));
await browser.close();
console.log("ALL PASS roomcode-fix-check");

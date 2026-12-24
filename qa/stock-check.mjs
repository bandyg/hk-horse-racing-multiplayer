// 炒股日浏览器检查：手机视口游客买卖+注册入口+双榜+邀请链接
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../node_modules/playwright/index.mjs";
const PORT=3212,BASE=`http://127.0.0.1:${PORT}`;
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),"..");
const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
delete env.MONGODB_URI;delete env.RESEND_API_KEY;
const server=spawn("node",["server.mjs"],{cwd:root,env});
let log="";server.stdout.on("data",d=>log+=d);server.stderr.on("data",d=>log+=d);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function assert(c,m){if(!c)throw new Error("ASSERT FAIL: "+m);console.log("ok -",m)}
try{
  for(let i=0;i<50;i++){try{const r=await fetch(BASE+"/health");if(r.ok)break}catch{}await sleep(100)}
  // 拨到上午盘
  let m=await (await fetch(BASE+"/api/stock/market")).json();
  await fetch(BASE+"/api/stock/dev/set-time",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({offsetMs:(60-m.tick)*1000})});
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on("console",msg=>{if(msg.type()==="error")errors.push(msg.text())});
  page.on("pageerror",e=>errors.push(String(e)));
  await page.goto(BASE+"/stock?invite=abcd1234",{waitUntil:"networkidle"});
  await page.waitForSelector(".srow");
  assert((await page.locator(".srow").count())===24,"24 stocks listed (mobile)");
  assert((await page.locator("#msg").innerText()).includes("邀请"),"invite landing message shown");
  // 游客买入
  await page.fill("#qty","100");await page.click("#btnBuy");await sleep(400);
  let msg=await page.locator("#msg").innerText();
  assert(msg.includes("买入"),"guest buy: "+msg);
  assert((await page.locator("#holdBody").innerText()).length>5,"holding shown");
  await page.screenshot({path:path.join(root,"qa/26-stock-mobile.png")});
  // 注册流程（OTP 从服务器日志取）
  await page.fill("#email","qa-stock@test.dev");await page.click("#btnOtp");await sleep(500);
  const mm=[...log.matchAll(/OTP for qa-stock@test\.dev: (\d{6})/g)];
  assert(mm.length,"OTP sent (dev log)");
  await page.fill("#otp",mm[mm.length-1][1]);await page.fill("#nick","QA股民");
  await page.click("#btnLogin");await sleep(1200);
  msg=await page.locator("#msg").innerText();
  assert((await page.locator("#userBox").isVisible()),"logged in, user box visible");
  const inviteBox=await page.locator("#inviteBox").innerText();
  assert(inviteBox.includes("/stock?invite="),"invite link generated: "+inviteBox);
  // 登录后买入（服务端交易）
  await page.fill("#qty","100");await page.click("#btnBuy");await sleep(600);
  msg=await page.locator("#msg").innerText();
  assert(msg.includes("买入"),"registered buy via server: "+msg);
  // 双榜切换
  await page.click("#tabSeason");await sleep(600);
  const rank=await page.locator("#rankBody").innerText();
  assert(rank.includes("QA股民"),"season leaderboard shows me");
  await page.click("#tabTotal");await sleep(600);
  assert((await page.locator("#rankBody").innerText()).includes("QA股民"),"total leaderboard shows me");
  await page.screenshot({path:path.join(root,"qa/27-stock-mobile-loggedin.png"),fullPage:true});
  assert(errors.length===0,"console zero errors: "+errors.join(" | "));
  await browser.close();
  console.log("\nALL STOCK BROWSER CHECKS PASSED");
}finally{server.kill()}

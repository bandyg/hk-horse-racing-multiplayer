// 老板模拟器浏览器检查：手机视口游客试玩+注册选王牌+行动+双榜+邀请链接
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../node_modules/playwright/index.mjs";
const PORT=3214,BASE=`http://127.0.0.1:${PORT}`;
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),"..");
const env={...process.env,PORT:String(PORT),ENABLE_DEV_ENDPOINTS:"1"};
delete env.MONGODB_URI;delete env.RESEND_API_KEY;
const server=spawn("node",["server.mjs"],{cwd:root,env});
let log="";server.stdout.on("data",d=>log+=d);server.stderr.on("data",d=>log+=d);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function assert(c,m){if(!c)throw new Error("ASSERT FAIL: "+m+"\n"+log);console.log("ok -",m)}
try{
  for(let i=0;i<50;i++){try{const r=await fetch(BASE+"/health");if(r.ok)break}catch{}await sleep(100)}
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on("console",msg=>{if(msg.type()==="error")errors.push(msg.text())});
  page.on("pageerror",e=>errors.push(String(e)));
  await page.goto(BASE+"/boss?invite=abcd1234",{waitUntil:"networkidle"});
  await page.waitForSelector("#board tr");
  assert((await page.locator("#board tr").count())>=8,"leaderboard with AI bosses shown");
  assert((await page.locator("#msg").innerText()).includes("邀请"),"invite landing message");
  // 游客试玩：选王牌鞭策
  await page.click("#gAces button:nth-child(5)");await sleep(300);
  assert(await page.locator("#gGame").isVisible(),"guest trial started");
  await page.click("#gGame .grid button:nth-child(1)");await sleep(300);
  assert((await page.locator("#gLog").innerText()).includes("鞭策"),"guest whip works");
  await page.screenshot({path:path.join(root,"qa/28-boss-guest-mobile.png")});
  // 注册登录
  await page.fill("#email","qa-boss@test.dev");await page.click("#btnOtp");await sleep(500);
  const mm=[...log.matchAll(/OTP for qa-boss@test\.dev: (\d{6})/g)];
  assert(mm.length,"OTP sent (dev log)");
  await page.fill("#otp",mm[mm.length-1][1]);await page.fill("#nick","QA老板");
  await page.click("#btnLogin");await sleep(1000);
  assert(await page.locator("#pick").isVisible(),"ace picker after login");
  await page.click("#aces button:nth-child(3)");await sleep(600);
  assert(await page.locator("#game").isVisible(),"world room game visible");
  assert((await page.locator("#inviteBox").innerText()).includes("/boss?invite="),"invite link generated");
  // 鞭策 + 选目标使绊子
  await page.click("#game .card:nth-child(2) .grid button:nth-child(1)");await sleep(600);
  assert((await page.locator("#msg").innerText()).includes("鞭策"),"online whip: "+await page.locator("#msg").innerText());
  await page.locator("#board tr:not(.me)").nth(1).click();await sleep(300);
  assert(!(await page.locator("#target").innerText()).includes("未选"),"target selected from board: "+await page.locator("#target").innerText());
  await page.getByRole("button",{name:/^🕳️ 使绊子/}).first().click();await sleep(600);
  const msg=await page.locator("#msg").innerText();
  assert(/绊子|保护|抓包/.test(msg),"sabotage outcome: "+msg);
  // 双榜切换
  await page.click("#tabSeason");await sleep(600);
  assert((await page.locator("#board").innerText()).includes("本周增量"),"season board shown");
  await page.screenshot({path:path.join(root,"qa/29-boss-online-mobile.png")});
  assert(errors.length===0,"console zero errors: "+errors.join(" | "));
  await browser.close();
  console.log("\nALL BOSS BROWSER CHECKS PASSED");
}catch(e){console.error(e);process.exitCode=1}
finally{server.kill()}

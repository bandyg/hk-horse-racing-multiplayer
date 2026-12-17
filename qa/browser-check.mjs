// Headless browser check: lobby -> betting -> settlement/leaderboard screenshots.
// Run with server up (short timers), e.g. BET_SECONDS=6 RACE_SECONDS=2 SETTLE_SECONDS=30
//   node qa/browser-check.mjs [baseUrl]
import { chromium } from "../../node_modules/playwright/index.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const BASE = process.argv[2] || "http://127.0.0.1:3108";
const QA = path.dirname(fileURLToPath(import.meta.url));
const errors = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", e => errors.push(String(e)));
await page.goto(BASE, { waitUntil: "networkidle" });
await page.fill("#nickname", "阿强");
await page.click('[data-testid="create"]');
await page.waitForSelector("#screen-lobby:not([hidden])");
const code = (await page.textContent("#lobby-code")).trim();
console.log("room code", code);
// second player joins via API so lobby/betting show multiple players
await fetch(`${BASE}/api/rooms/${code}/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nickname: "小美" }) });
await page.waitForFunction(() => document.querySelector("#lobby-count").textContent.includes("2/8"));
await page.screenshot({ path: path.join(QA, "01-lobby.png"), fullPage: true });
await page.click('[data-testid="start"]');
await page.waitForSelector("#screen-bet:not([hidden])");
await page.click('[data-testid="horse-1"]');
await page.click('[data-testid="bet"]');
await page.waitForFunction(() => document.querySelector("#summary").textContent.includes("已下注"));
await page.screenshot({ path: path.join(QA, "02-betting.png"), fullPage: true });
await page.waitForSelector("#screen-settle:not([hidden])", { timeout: 30000 });
await page.screenshot({ path: path.join(QA, "03-leaderboard.png"), fullPage: true });
const lb = await page.textContent("#leaderboard");
if (!lb.includes("阿强") || !lb.includes("小美")) throw new Error("leaderboard missing players");
await browser.close();
if (errors.length) throw new Error("console errors: " + errors.join(" | "));
console.log("BROWSER CHECK PASSED, zero console errors; screenshots in qa/");

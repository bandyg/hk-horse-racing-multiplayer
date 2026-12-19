// Account-mode end-to-end test: spawns the server with the in-memory adapter
// and dev mail mode (OTP printed to server log), then runs the full flow.
// Usage: node test/account.mjs
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, PORT: String(PORT), ENABLE_DEV_ENDPOINTS: "1" };
delete env.MONGODB_URI; delete env.MONGODB_DB; delete env.RESEND_API_KEY;
const server = spawn("node", ["server.mjs"], { cwd: root, env });
let log = "";
server.stdout.on("data", d => { log += d; });
server.stderr.on("data", d => { log += d; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAIL: " + msg); console.log("ok -", msg); }
async function api(path, body, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const r = await fetch(BASE + path, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}
async function otpFor(email) {
  for (let i = 0; i < 50; i++) {
    const m = [...log.matchAll(new RegExp(`OTP for ${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\d{6})`, "g"))];
    if (m.length) return m[m.length - 1][1];
    await sleep(100);
  }
  throw new Error("OTP not found in server log for " + email + "\n" + log);
}
async function login(email, nickname) {
  let r = await api("/api/auth/request-otp", { email });
  assert(r.status === 200 && !JSON.stringify(r.d).includes("code\":"), "OTP requested, code not in response");
  const code = await otpFor(email);
  r = await api("/api/auth/verify-otp", { email, code, nickname });
  assert(r.status === 200 && r.d.token, "login ok for " + email);
  return r.d;
}

try {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + "/health"); if (r.ok) break; } catch {}
    await sleep(100);
  }
  // leaderboard is public and empty at first
  let r = await api("/api/leaderboard");
  assert(r.status === 200 && Array.isArray(r.d.leaderboard), "public leaderboard responds");

  // wrong OTP rejected
  await api("/api/auth/request-otp", { email: "a@test.dev" });
  const codeA = await otpFor("a@test.dev");
  const wrong = codeA === "000000" ? "111111" : "000000";
  r = await api("/api/auth/verify-otp", { email: "a@test.dev", code: wrong, nickname: "阿强" });
  assert(r.status === 400, "wrong OTP rejected");
  // resend cooldown
  r = await api("/api/auth/request-otp", { email: "a@test.dev" });
  assert(r.status === 429, "OTP resend cooldown enforced");
  // correct OTP, new user needs nickname first
  r = await api("/api/auth/verify-otp", { email: "a@test.dev", code: codeA });
  assert(r.d.needNickname === true, "new user asked for nickname");
  r = await api("/api/auth/verify-otp", { email: "a@test.dev", code: codeA, nickname: "阿强" });
  assert(r.d.token && r.d.user.balance === 1000, "registered with balance 1000");
  const A = r.d;

  const B = await login("b@test.dev", "小美");

  // start race: no trueP leak, resume returns same race
  r = await api("/api/account/race/start", {}, A.token);
  assert(r.d.race.horses.length === 8 && !("trueP" in r.d.race.horses[0]), "race started, trueP not leaked");
  const raceId = r.d.race.raceId;
  r = await api("/api/account/me", null, A.token);
  assert(r.d.openRace && r.d.openRace.raceId === raceId, "refresh resumes same open race");
  r = await api("/api/account/race/start", {}, A.token);
  assert(r.d.race.raceId === raceId, "second start returns same open race (one at a time)");

  // bet settles and balance moves consistently
  const fav = [...r.d.race.horses].sort((x, y) => x.winOdds - y.winOdds)[0];
  r = await api("/api/account/race/bet", { raceId, type: "win", picks: [fav.no], stake: 50 }, A.token);
  assert(r.status === 200 && r.d.result.order.length === 8, "bet settled with full order");
  assert(r.d.result.balanceAfter === 1000 + r.d.result.delta || r.d.result.bankrupt,
    "balanceAfter = 1000 + delta");
  assert(r.d.user.balance === r.d.result.balanceAfter && r.d.user.totalRaces === 1,
    "user balance persisted, totalRaces=1");
  const balA = r.d.user.balance;

  // repeat bet on settled race rejected
  r = await api("/api/account/race/bet", { raceId, type: "win", picks: [fav.no], stake: 50 }, A.token);
  assert(r.status === 409, "repeat bet on settled race rejected");

  // stake > balance rejected; invalid stake rejected
  r = await api("/api/account/race/start", {}, B.token);
  const raceB = r.d.race.raceId;
  await api("/api/dev/set-balance", { balance: 30 }, B.token);
  r = await api("/api/account/race/bet", { raceId: raceB, type: "win", picks: [1], stake: 100 }, B.token);
  assert(r.status === 400, "stake over balance rejected");
  r = await api("/api/account/race/bet", { raceId: raceB, type: "win", picks: [1], stake: 15 }, B.token);
  assert(r.status === 400, "invalid stake rejected");

  // bankruptcy: balance 15, bet 10 on a longshot; force loss by trying quinella pairs is
  // not deterministic, so set balance 5 (<10 after any loss) and bet 10 is impossible;
  // instead set 10 and bet 10 repeatedly on fresh races until a loss bankrupts.
  await api("/api/dev/set-balance", { balance: 10 }, B.token);
  let bankrupt = false, guard = 0;
  while (!bankrupt && guard++ < 30) {
    let s = await api("/api/account/race/start", {}, B.token);
    const long = [...s.d.race.horses].sort((x, y) => y.winOdds - x.winOdds)[0];
    let b = await api("/api/account/race/bet",
      { raceId: s.d.race.raceId, type: "win", picks: [long.no], stake: 10 }, B.token);
    assert(b.status === 200, "bankruptcy-loop bet settles");
    if (b.d.result.bankrupt) {
      bankrupt = true;
      assert(b.d.user.balance === 1000 && b.d.user.bankruptcies >= 1,
        "bankruptcy resets balance to 1000 and counts");
    } else {
      await api("/api/dev/set-balance", { balance: 10 }, B.token);
    }
  }
  assert(bankrupt, "bankruptcy eventually triggered and reset");

  // leaderboard sorted by balance desc, both users present
  r = await api("/api/leaderboard");
  const board = r.d.leaderboard;
  assert(board.length === 2, "both account users on leaderboard");
  assert(board[0].balance >= board[1].balance, "leaderboard sorted by balance desc");
  assert(board.every(x => x.nickname && x.peak >= 1000 && "bankruptcies" in x),
    "leaderboard rows have nickname/peak/bankruptcies");
  console.log("board:", board.map(x => `${x.nickname} ${x.balance}`).join(" | "), "| A balance", balA);

  // unauthenticated account access rejected
  r = await api("/api/account/me");
  assert(r.status === 401, "me without token rejected");

  console.log("ALL ACCOUNT TESTS PASS");
} finally {
  server.kill();
}

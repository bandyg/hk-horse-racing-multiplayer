// Simulate 3 players over HTTP through all 5 races. Usage:
//   BET_SECONDS=3 RACE_SECONDS=2 SETTLE_SECONDS=1 node server.mjs &
//   node test/simulate.mjs [baseUrl]
const BASE = process.argv[2] || "http://127.0.0.1:3000";
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAIL: " + msg); }
async function api(path, body) {
  const r = await fetch(BASE + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(path + " -> " + r.status + " " + (d.error || ""));
  return d;
}
async function state(p) { return (await api(`/api/rooms/${p.roomCode}/state?token=${p.token}`)).state; }
async function waitPhase(p, phases, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await state(p);
    if (phases.includes(s.phase)) return s;
    await sleep(200);
  }
  throw new Error("timeout waiting for " + phases.join("/"));
}

const host = await api("/api/rooms", { nickname: "阿强" });
const code = host.roomCode;
console.log("room", code);
const players = [{ ...host, name: "阿强" }];
for (const name of ["小美", "大文"]) {
  const j = await api(`/api/rooms/${code}/join`, { nickname: name });
  players.push({ ...j, name });
}
assert(players.length === 3, "3 players joined");

// error cases
let err = null;
try { await api(`/api/rooms/ZZZZZ/join`, { nickname: "路人" }); } catch (e) { err = e; }
assert(err && /找不到这个房间/.test(err.message), "unknown room error in Chinese");
err = null;
try { await api(`/api/rooms/${code}/join`, { nickname: "阿强" }); } catch (e) { err = e; }
assert(err && /已被占用/.test(err.message), "duplicate nickname rejected");

await api(`/api/rooms/${code}/start`, { token: players[0].token });
const balances = Object.fromEntries(players.map(p => [p.name, 1000]));

for (let race = 0; race < 5; race++) {
  const s = await waitPhase(players[0], ["betting"]);
  assert(s.raceIdx === race, "race index " + race);
  assert(s.race.horses.length === 8, "8 horses");
  assert(!("trueP" in s.race.horses[0]), "trueP not leaked pre-settlement");
  const fav = [...s.race.horses].sort((a, b) => a.winOdds - b.winOdds)[0];
  const long = [...s.race.horses].sort((a, b) => b.winOdds - a.winOdds)[0];
  // P1 win on favourite; P2 place; P3 quinella — except race 2 where P3 passes (timeout)
  await api(`/api/rooms/${code}/bet`, { token: players[0].token, type: "win", picks: [fav.no], stake: 50 });
  if (race === 0) { // bet change: overwrite with a different horse/stake
    await api(`/api/rooms/${code}/bet`, { token: players[0].token, type: "win", picks: [long.no], stake: 20 });
    const mine = (await state(players[0])).you.bet;
    assert(mine.picks[0] === long.no && mine.stake === 20, "bet change overwrites");
  }
  await api(`/api/rooms/${code}/bet`, { token: players[1].token, type: "place", picks: [fav.no], stake: 50 });
  if (race !== 2) {
    const second = s.race.horses.find(h => h.no !== fav.no);
    await api(`/api/rooms/${code}/bet`, { token: players[2].token, type: "quinella", picks: [fav.no, second.no], stake: 20 });
  }
  // invalid bet rejected
  err = null;
  try { await api(`/api/rooms/${code}/bet`, { token: players[1].token, type: "win", picks: [1], stake: 999 }); } catch (e) { err = e; }
  assert(err && /注码/.test(err.message), "invalid stake rejected");

  let settled = null;
  for (let i = 0; i < 150 && !settled; i++) {
    const s2 = await state(players[0]);
    if ((s2.phase === "settlement" || s2.phase === "final") && s2.settlement?.raceIdx === race) settled = s2;
    else await sleep(200);
  }
  assert(settled, "reached settlement race " + race);
  // if auto-advanced already, fetch settlement from history via final/settlement state of last check:
  const st = settled.settlement;
  assert(st && st.raceIdx === race, "settlement for race " + race);
  for (const row of st.rows) {
    const expectedDelta = row.bet ? row.payout - row.bet.stake : 0;
    assert(row.delta === expectedDelta, `delta math ${row.nickname} race ${race}`);
    assert(row.balanceBefore === balances[row.nickname], `balanceBefore ${row.nickname} race ${race}: ${row.balanceBefore} vs ${balances[row.nickname]}`);
    assert(row.balanceAfter === row.balanceBefore + row.delta, "balanceAfter math");
    assert(row.balanceAfter >= 0, "no negative balance");
    balances[row.nickname] = row.balanceAfter;
  }
  if (race === 2) {
    const passer = st.rows.find(r => r.nickname === "大文");
    assert(!passer.bet && passer.delta === 0, "timeout/pass settles at 0");
  }
  console.log(`race ${race + 1} winner #${st.order[0]} balances`, { ...balances });
  if (race < 4 && settled.phase === "settlement") {
    await api(`/api/rooms/${code}/next`, { token: players[0].token });
  }
}
const final = await waitPhase(players[0], ["final"]);
const ranks = final.finalRanking;
assert(ranks.length === 3, "final ranking has 3 players");
for (let i = 1; i < ranks.length; i++)
  assert(ranks[i - 1].balance >= ranks[i].balance, "ranking sorted by total desc");
for (const r of ranks) assert(r.balance === balances[r.nickname], "final balance matches settlement chain");
console.log("FINAL RANKING", ranks.map(r => `${r.rank}. ${r.nickname} ${r.balance}`).join(" | "));

// rematch resets
const again = await api(`/api/rooms/${code}/rematch`, { token: players[0].token });
assert(again.state.phase === "betting" && again.state.players.every(p => p.balance === 1000), "rematch resets to 1000");
console.log("ALL SIMULATION CHECKS PASSED");

// 机器人自我对局统计：入池率(VPIP)、翻前加注率(PFR)、每百手盈亏(bb/100)、决策耗时
import { createGame, startHand, applyAction, advance, viewFor, normalizeAction } from '../js/engine/game.js';
import { decide } from '../js/ai/strategy.js';
import { mulberry32 } from '../js/engine/cards.js';

const HANDS = Number(process.argv[2] || 1500);
const lineup = (process.argv[3] || 'pro,tag,lag,station,rock,pro').split(',');
const rng = mulberry32(42);
const stats = lineup.map((s) => ({ style: s, hands: 0, vpip: 0, pfr: 0, net: 0 }));
let decisions = 0, time = 0, maxTime = 0;
const g = createGame({ players: lineup.map((s, i) => ({ name: s + i, style: s, chips: 2000 })), sb: 10, bb: 20, seed: 1 });
for (let h = 0; h < HANDS; h++) {
  for (const p of g.players) if (p.chips < 2000) { stats[p.seat].net -= 2000 - p.chips; p.chips = 2000; } else if (p.chips > 2000) { stats[p.seat].net += p.chips - 2000; p.chips = 2000; }
  startHand(g);
  const vp = new Set(), pr = new Set();
  while (g.stage !== 'complete') {
    if (g.roundOver) { advance(g); continue; }
    const seat = g.toAct;
    const t = performance.now();
    const d = decide(viewFor(g, seat), g.players[seat].style, { rng });
    const dt = performance.now() - t;
    time += dt; decisions++; maxTime = Math.max(maxTime, dt);
    const a = normalizeAction(g, d.action);
    if (g.stage === 'preflop') { if (a.type === 'call' || a.type === 'raise') vp.add(seat); if (a.type === 'raise') pr.add(seat); }
    applyAction(g, seat, a);
  }
  for (const s of stats) s.hands++;
  for (const s of vp) stats[s].vpip++;
  for (const s of pr) stats[s].pfr++;
}
for (const p of g.players) stats[p.seat].net += p.chips - 2000;
console.log(`${HANDS} 手，平均决策 ${(time / decisions).toFixed(1)}ms，最慢 ${maxTime.toFixed(0)}ms`);
for (const s of stats) console.log(s.style.padEnd(8), 'VPIP', (s.vpip / s.hands * 100).toFixed(0).padStart(3) + '%', ' PFR', (s.pfr / s.hands * 100).toFixed(0).padStart(3) + '%', '  bb/100', (s.net / 20 / s.hands * 100).toFixed(1));

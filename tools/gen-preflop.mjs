// 离线计算 169 种起手牌对 1 个、3 个随机对手的胜率，生成 js/ai/preflop-table.js
// 运行：node tools/gen-preflop.mjs [每类模拟次数，默认 40000]
import { writeFileSync } from 'node:fs';
import { evaluate } from '../js/engine/evaluator.js';
import { makeCard, mulberry32, RANKS } from '../js/engine/cards.js';

const TRIALS = Number(process.argv[2] || 40000);
const rng = mulberry32(20261216);

function equity(hero, opps, trials) {
  const rest = [];
  for (let c = 0; c < 52; c++) if (!hero.includes(c)) rest.push(c);
  const need = opps * 2 + 5;
  let total = 0;
  const cards7 = new Array(7);
  for (let t = 0; t < trials; t++) {
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rng() * (rest.length - i));
      const tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp;
    }
    const board = rest.slice(opps * 2, need);
    cards7[0] = hero[0]; cards7[1] = hero[1];
    for (let k = 0; k < 5; k++) cards7[2 + k] = board[k];
    const hs = evaluate(cards7);
    let best = 0, ties = 0, lost = false;
    for (let o = 0; o < opps; o++) {
      cards7[0] = rest[o * 2]; cards7[1] = rest[o * 2 + 1];
      const s = evaluate(cards7);
      if (s > hs) { lost = true; break; }
      if (s === hs) ties++;
    }
    if (!lost) total += 1 / (ties + 1);
  }
  return total / trials;
}

const rows = [];
for (let hi = 12; hi >= 0; hi--) {
  for (let lo = hi; lo >= 0; lo--) {
    const kinds = hi === lo ? ['p'] : ['s', 'o'];
    for (const k of kinds) {
      const hero = k === 'o' || k === 'p' ? [makeCard(hi, 0), makeCard(lo, 1)] : [makeCard(hi, 0), makeCard(lo, 0)];
      const key = RANKS[hi] + RANKS[lo] + (k === 'p' ? '' : k);
      const combos = k === 'p' ? 6 : k === 's' ? 4 : 12;
      const eq1 = equity(hero, 1, TRIALS);
      const eq3 = equity(hero, 3, Math.floor(TRIALS / 2));
      rows.push({ key, combos, eq1, eq3, score: eq1 / 0.5 + eq3 / 0.25 });
    }
  }
}
rows.sort((a, b) => b.score - a.score);
let cum = 0;
for (const r of rows) {
  cum += r.combos;
  r.top = cum / 1326;
}
const table = {};
for (const r of rows) table[r.key] = [+r.eq1.toFixed(4), +r.eq3.toFixed(4), +r.top.toFixed(4)];
const src = `// 由 tools/gen-preflop.mjs 生成，每类 ${TRIALS} 次模拟。不要手改。
// 键：如 "AKs"（同花）、"AKo"（不同花）、"QQ"（对子）
// 值：[对 1 个随机对手的胜率, 对 3 个随机对手的胜率, 排名百分位（这手牌在前百分之多少）]
// 排名按 两项胜率各自相对"平均份额"的和 排序：兼顾单挑强度和多人底池的可玩性。
export const PREFLOP = ${JSON.stringify(table)};
`;
writeFileSync(new URL('../js/ai/preflop-table.js', import.meta.url), src);
console.log('top 12:', rows.slice(0, 12).map((r) => r.key).join(' '));
console.log('bottom 6:', rows.slice(-6).map((r) => r.key).join(' '));
for (const k of ['AA', 'KK', 'AKs', 'AKo', '22', '72o', '32o', 'T9s', 'A2o', '76s'])
  console.log(k, table[k]);

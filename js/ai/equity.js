// 对"对手可能的牌"（范围）做蒙特卡洛模拟，估计胜率。
// 对手范围 = 翻前动作决定的起手牌权重 × 翻后动作决定的牌力接受概率。
import { evaluate, categoryOf } from '../engine/evaluator.js';
import { rankOf, suitOf } from '../engine/cards.js';
import { CLASS_OF } from './ranges.js';

function straightHigh(mask) {
  for (let h = 12; h >= 4; h--) if (((mask >> (h - 4)) & 31) === 31) return h;
  if ((mask & 4111) === 4111) return 3;
  return -1;
}

// 听牌：同花听牌（差 1 张）、两头顺/双卡顺（至少 2 种点数能成顺）
export function draws(hole, board) {
  const out = { flush: false, straight: false, gutshot: false };
  if (board.length >= 5 || board.length < 3) return out;
  const all = hole.concat(board);
  for (let s = 0; s < 4; s++) {
    const n = all.filter((c) => suitOf(c) === s).length;
    if (n === 4 && hole.some((c) => suitOf(c) === s)) out.flush = true;
  }
  let mask = 0, bmask = 0;
  for (const c of all) mask |= 1 << rankOf(c);
  for (const c of board) bmask |= 1 << rankOf(c);
  if (straightHigh(mask) >= 0) return out;
  let outs = 0;
  for (let r = 0; r < 13; r++) {
    if (mask & (1 << r)) continue;
    if (straightHigh(mask | (1 << r)) >= 0 && straightHigh(bmask | (1 << r)) < 0) outs++;
  }
  if (outs >= 2) out.straight = true;
  else if (outs === 1) out.gutshot = true;
  return out;
}

// 牌力分级（相对公共牌）：3 两对以上且用到手牌；2 顶对/超对；1 小对子或强听牌；0 空气
export function strengthLevel(hole, board) {
  if (board.length < 3) return 1;
  const made = categoryOf(evaluate(hole.concat(board)));
  const base = categoryOf(evaluate(board));
  if (made >= 2 && made > base) return 3;
  if (made === 1 && base === 0) {
    const top = Math.max(...board.map(rankOf));
    const r1 = rankOf(hole[0]), r2 = rankOf(hole[1]);
    const pairRank = r1 === r2 ? r1 : board.some((c) => rankOf(c) === r1) ? r1 : r2;
    if (pairRank >= top) return 2;
    return 1;
  }
  const d = draws(hole, board);
  if (d.flush || d.straight) return 1;
  return made > base ? 1 : 0;
}

// 翻后行为 → 各牌力等级被接受的概率
export const POST_WEIGHTS = {
  aggr: [0.35, 0.65, 0.9, 1],
  call: [0.25, 0.85, 1, 0.9],
  check: [1, 1, 0.8, 0.6],
  none: [1, 1, 1, 1],
};

// opponents: [{ weights: Float32Array(169), post: 'aggr'|'call'|'check'|'none' }]
// 做法：先列出每个对手范围里所有不和已知牌冲突的具体组合，再按权重抽样；
// 抽到和本轮已发出的牌冲突的组合就重抽。窄范围（比如只有 QQ）也不会失真。
export function equityVsRanges({ hole, board, opponents, trials = 800, rng = Math.random }) {
  const known = new Set(hole.concat(board));
  const deck = [];
  for (let c = 0; c < 52; c++) if (!known.has(c)) deck.push(c);
  const lists = opponents.map(({ weights }) => {
    const list = [];
    for (let x = 0; x < deck.length; x++)
      for (let y = x + 1; y < deck.length; y++) {
        const a = deck[x], b = deck[y];
        const w = weights ? weights[CLASS_OF[a * 52 + b]] : 1;
        if (w > 0) list.push(a, b, w);
      }
    if (!list.length) for (let x = 0; x < deck.length; x++) for (let y = x + 1; y < deck.length; y++) list.push(deck[x], deck[y], 1);
    return list;
  });
  const need = 5 - board.length;
  const opps = opponents.length;
  const taken = new Uint8Array(52);
  const mine = new Array(7);
  const theirs = new Array(7);
  const oppHoles = new Array(opps * 2);
  const postBoard = board.length >= 3;
  let score = 0, wins = 0, ties = 0;
  for (let t = 0; t < trials; t++) {
    taken.fill(0);
    for (let o = 0; o < opps; o++) {
      const list = lists[o];
      const nCombos = list.length / 3;
      const pw = POST_WEIGHTS[opponents[o].post || 'none'];
      let a = -1, b = -1;
      for (let tries = 0; tries < 3000; tries++) {
        const k = Math.floor(rng() * nCombos) * 3;
        const ca = list[k], cb = list[k + 1];
        if (taken[ca] || taken[cb]) continue;
        let w = list[k + 2];
        if (postBoard && pw !== POST_WEIGHTS.none) w *= pw[strengthLevel([ca, cb], board)];
        if (tries > 2500 || rng() < w) { a = ca; b = cb; break; }
      }
      if (a < 0) { // 极少见：范围里的牌都被占了，随便发两张
        do a = deck[Math.floor(rng() * deck.length)]; while (taken[a]);
        taken[a] = 1;
        do b = deck[Math.floor(rng() * deck.length)]; while (taken[b]);
      }
      taken[a] = 1; taken[b] = 1;
      oppHoles[o * 2] = a;
      oppHoles[o * 2 + 1] = b;
    }
    mine[0] = hole[0]; mine[1] = hole[1];
    let m = 2;
    for (const c of board) { mine[m] = c; theirs[m] = c; m++; }
    for (let k = 0; k < need; k++) {
      let c;
      do c = deck[Math.floor(rng() * deck.length)]; while (taken[c]);
      taken[c] = 1;
      mine[m] = c; theirs[m] = c; m++;
    }
    const hs = evaluate(mine);
    let lost = false, tie = 0;
    for (let o = 0; o < opps; o++) {
      theirs[0] = oppHoles[o * 2]; theirs[1] = oppHoles[o * 2 + 1];
      const s = evaluate(theirs);
      if (s > hs) { lost = true; break; }
      if (s === hs) tie++;
    }
    if (!lost) {
      score += 1 / (tie + 1);
      if (tie) ties++; else wins++;
    }
  }
  return { equity: score / trials, win: wins / trials, tie: ties / trials };
}

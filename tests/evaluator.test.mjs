import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, categoryOf, describeScore, bestFive, compareWhy } from '../js/engine/evaluator.js';
import { parseCards, rankOf, suitOf, mulberry32, shuffle, fullDeck } from '../js/engine/cards.js';

const ev = (s) => evaluate(parseCards(s));

test('牌型类别', () => {
  const cases = [
    ['As Ks Qs Js Ts 2d 3c', 8, '皇家同花顺'],
    ['9h 8h 7h 6h 5h Ad Kc', 8, '同花顺（到 9）'],
    ['7c 7d 7h 7s Kd 2c 3c', 7, '四条 7'],
    ['Qc Qd Qh 4s 4d 2c 3h', 6, '葫芦（Q 带 4）'],
    ['Ah Jh 8h 4h 2h Kd Kc', 5, '同花（A 高）'],
    ['9c 8d 7h 6s 5c Ad Ac', 4, '顺子（到 9）'],
    ['Ac 2d 3h 4s 5c Kd Qc', 4, '顺子（到 5）'],
    ['8c 8d 8h Ks 2c 3d 9h', 3, '三条 8'],
    ['Kc Kd 7h 7s 2c 3d 9h', 2, '两对（K 和 7）'],
    ['Jc Jd 7h 5s 2c 3d 9h', 1, '一对 J'],
    ['Ac Jd 7h 5s 2c 3d 9h', 0, '高牌 A'],
  ];
  for (const [cards, cat, name] of cases) {
    const s = ev(cards);
    assert.equal(categoryOf(s), cat, cards);
    assert.equal(describeScore(s), name, cards);
  }
});

test('常见比较', () => {
  assert.ok(ev('Ac 2d 3h 4s 5c Kd Qd') < ev('2c 3d 4h 5s 6c Kd Qd'), 'A2345 是最小的顺子');
  assert.ok(ev('Ah 2h 3h 4h 5h Kd Qd') < ev('2c 3c 4c 5c 6c Kd Qd'), '5 高同花顺小于 6 高同花顺');
  assert.ok(ev('Ah 2h 3h 4h 5h Kd Qd') > ev('Kc Kd Kh Ks 2c 3d 4h'), '同花顺大于四条');
  assert.equal(ev('Kc Kd 7h 7s 2c 2d Ah'), ev('Kh Ks 7c 7d 3c 3d As'), '三对时第三对不算，只看踢脚 A');
  assert.ok(ev('Kc Kd 7h 7s 2c 2d Ah') > ev('Kc Kd 7h 7s 2c 2d Qh'), '两对比踢脚');
  assert.ok(ev('7c 7d 7h 5s 5c 5d 2h') > ev('7c 7d 7h 4s 4c Ad 2h'), '两个三条：7 带 5 > 7 带 4');
  assert.ok(ev('Ah Kh 9h 5h 3h 2c 2d') > ev('Ah Kh 9h 5h 2h Qc Qd'), '同花比第五张');
  assert.equal(ev('2c 3d As Ks Qs Js Ts'), ev('4c 5d As Ks Qs Js Ts'), '公共牌皇家同花顺平分');
});

test('bestFive 返回组成最大牌型的 5 张', () => {
  const cards = parseCards('Kc Kd 7h 7s 2c 2d Ah');
  const five = bestFive(cards);
  assert.equal(five.length, 5);
  assert.equal(evaluate(five), evaluate(cards));
});

// 独立的朴素实现：枚举 21 种 5 张组合，用排序 + 分组的另一种写法评估
function naive5(cards) {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const suits = cards.map(suitOf);
  const flush = suits.every((s) => s === suits[0]);
  const uniq = [...new Set(ranks)];
  let straightHigh = -1;
  if (uniq.length === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks.join() === '12,3,2,1,0') straightHigh = 3;
  }
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, c]) => [c, +r])
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const order = groups.map((g) => g[1]);
  const shape = groups.map((g) => g[0]).join('');
  if (flush && straightHigh >= 0) return [8, straightHigh];
  if (shape === '41') return [7, ...order];
  if (shape === '32') return [6, ...order];
  if (flush) return [5, ...ranks];
  if (straightHigh >= 0) return [4, straightHigh];
  if (shape === '311') return [3, ...order];
  if (shape === '221') return [2, ...order];
  if (shape === '2111') return [1, ...order];
  return [0, ...ranks];
}
const cmp = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return Math.sign(d);
  }
  return 0;
};
function naive7(cards) {
  let best = null;
  for (let a = 0; a < 7; a++)
    for (let b = a + 1; b < 7; b++) {
      const five = cards.filter((_, i) => i !== a && i !== b);
      const s = naive5(five);
      if (!best || cmp(s, best) > 0) best = s;
    }
  return best;
}

test('与朴素实现逐手对照 30000 对随机 7 张牌', () => {
  const rng = mulberry32(12345);
  const catCount = new Array(9).fill(0);
  for (let i = 0; i < 30000; i++) {
    const d = shuffle(fullDeck(), rng);
    const a = d.slice(0, 7);
    const b = d.slice(7, 14);
    const ea = evaluate(a), eb = evaluate(b);
    catCount[categoryOf(ea)]++;
    assert.equal(categoryOf(ea), naive7(a)[0], 'category ' + a);
    assert.equal(Math.sign(ea - eb), cmp(naive7(a), naive7(b)), 'compare');
  }
  // 7 张牌的理论频率：一对约 43.8%、两对约 23.5%、高牌约 17.4%
  assert.ok(Math.abs(catCount[1] / 30000 - 0.438) < 0.015, '一对频率 ' + catCount[1] / 30000);
  assert.ok(Math.abs(catCount[2] / 30000 - 0.235) < 0.015, '两对频率 ' + catCount[2] / 30000);
  assert.ok(Math.abs(catCount[0] / 30000 - 0.174) < 0.015, '高牌频率 ' + catCount[0] / 30000);
});

test('教程小测验的解析：说清楚为什么谁大', () => {
  const why = (a, b) => compareWhy(ev(a), ev(b));
  // 同一对 A，比踢脚（用户反馈：原来只写“一对 A / 一对 A”，看不出为什么不是一样大）
  assert.equal(why('As Ad Qc 8h 3s', 'Ac Ah Jd 9s 8c'), '两手都是「一对 A」，就比剩下的 3 张（踢脚）：左边 Q、8、3，右边 J、9、8。最大的一张 Q 比 J 大，所以左边大。');
  assert.match(why('As Ad Qc 8h 3s', 'Ac Ah Qd 8s 2c'), /前 2 张一样，第 3 张 3 比 2 大，所以左边大/);
  assert.match(why('Ks Kh 7d 4c 2s', '9c 9d 5h 5s 3d'), /两对比一对大，所以右边大/);
  assert.match(why('Ac 2d 3h 4s 5c', '2c 3d 4h 5s 6d'), /6 比 5 大，所以右边大。A-2-3-4-5 里 A 当 1 用/);
  assert.match(why('Qc Qd Qh 4s 4d', 'Qc Qd Qh 5s 5d'), /三条一样（都是 Q），比对子：左边 4，右边 5/);
  assert.match(why('Ks Qd Jc Th 9s', 'Kh Qc Jd Ts 9d'), /平分/);
  // 随机 5 张对 5 张：解析里说的赢家必须和评估器一致，且不能出现 undefined
  const rng = mulberry32(7);
  for (let t = 0; t < 4000; t++) {
    const d = shuffle(fullDeck(), rng);
    const sa = evaluate(d.slice(0, 5));
    // 一半的局：右手 = 左手前 4 张换个花色（点数不变）+ 第 6 张牌，多数同牌型，覆盖比踢脚和平分的分支
    const recolor = (c) => (c & ~3) | ((c + 1) & 3);
    const sb = evaluate(t % 2 ? d.slice(5, 10) : [...d.slice(0, 4).map(recolor), d[5]]);
    const w = compareWhy(sa, sb);
    assert.ok(!/undefined|NaN/.test(w), w);
    if (sa > sb) assert.match(w, /所以左边大。/);
    else if (sb > sa) assert.match(w, /所以右边大。/);
    else assert.match(w, /平分/);
  }
});


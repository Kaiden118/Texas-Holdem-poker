// 5~7 张牌的牌型评估。返回一个整数分数，分数越大牌越大，可直接比较。
// 分数 = 牌型类别 × 13^5 + 按重要性排列的点数（13 进制）。
import { rankOf, suitOf, RANK_LABEL } from './cards.js';

const P = [1, 13, 169, 2197, 28561, 371293];
export const CATEGORY = 371293; // 13^5
export const CATEGORY_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

const rc = new Uint8Array(13);
const sc = new Uint8Array(4);
const sm = new Uint16Array(4);

const WHEEL = (1 << 12) | 0b1111; // A 2 3 4 5

function straightHigh(mask) {
  for (let h = 12; h >= 4; h--) if (((mask >> (h - 4)) & 31) === 31) return h;
  if ((mask & WHEEL) === WHEEL) return 3; // 5 高的顺子
  return -1;
}

// 从 rank 计数里按从大到小取 n 个踢脚，跳过 ex1/ex2
function kickers(n, ex1, ex2, start) {
  let s = 0;
  let p = start;
  for (let r = 12; r >= 0 && n > 0; r--) {
    if (r === ex1 || r === ex2 || rc[r] === 0) continue;
    s += r * P[p--];
    n--;
  }
  return s;
}

export function evaluate(cards) {
  rc.fill(0);
  sc.fill(0);
  sm.fill(0);
  let mask = 0;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const r = rankOf(c);
    const s = suitOf(c);
    rc[r]++;
    sc[s]++;
    sm[s] |= 1 << r;
    mask |= 1 << r;
  }
  let fs = -1;
  for (let s = 0; s < 4; s++) if (sc[s] >= 5) fs = s;
  if (fs >= 0) {
    const h = straightHigh(sm[fs]);
    if (h >= 0) return 8 * P[5] + h * P[4];
  }
  let q = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
  for (let r = 12; r >= 0; r--) {
    const n = rc[r];
    if (n === 4) q = r;
    else if (n === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
    else if (n === 2) { if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; }
  }
  if (q >= 0) return 7 * P[5] + q * P[4] + kickers(1, q, -1, 3);
  if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return 6 * P[5] + t1 * P[4] + Math.max(t2, p1) * P[3];
  if (fs >= 0) {
    let s = 0, p = 4;
    for (let r = 12; r >= 0 && p >= 0; r--) if (sm[fs] & (1 << r)) s += r * P[p--];
    return 5 * P[5] + s;
  }
  const sh = straightHigh(mask);
  if (sh >= 0) return 4 * P[5] + sh * P[4];
  if (t1 >= 0) return 3 * P[5] + t1 * P[4] + kickers(2, t1, -1, 3);
  if (p1 >= 0 && p2 >= 0) return 2 * P[5] + p1 * P[4] + p2 * P[3] + kickers(1, p1, p2, 2);
  if (p1 >= 0) return 1 * P[5] + p1 * P[4] + kickers(3, p1, -1, 3);
  return kickers(5, -1, -1, 4);
}

export const categoryOf = (score) => Math.floor(score / CATEGORY);

function digit(score, i) {
  return Math.floor(score / P[i]) % 13;
}

// 中文牌型描述，例如 "两对（K 和 7）"
export function describeScore(score) {
  const cat = categoryOf(score);
  const a = RANK_LABEL[digit(score, 4)];
  const b = RANK_LABEL[digit(score, 3)];
  switch (cat) {
    case 8: return digit(score, 4) === 12 ? '皇家同花顺' : `同花顺（到 ${a}）`;
    case 7: return `四条 ${a}`;
    case 6: return `葫芦（${a} 带 ${b}）`;
    case 5: return `同花（${a} 高）`;
    case 4: return `顺子（到 ${a}）`;
    case 3: return `三条 ${a}`;
    case 2: return `两对（${a} 和 ${b}）`;
    case 1: return `一对 ${a}`;
    default: return `高牌 ${a}`;
  }
}

// 每种牌型按什么顺序比：main 是组成牌型的部分（对子、三条……），kick 是踢脚的位置
const ORDER = [
  { kick: [4, 3, 2, 1, 0] }, // 高牌
  { main: [[4, '对子']], kick: [3, 2, 1] },
  { main: [[4, '大的那对'], [3, '小的那对']], kick: [2] },
  { main: [[4, '三条']], kick: [3, 2] },
  { main: [[4, '顺子最大的那张']] },
  { kick: [4, 3, 2, 1, 0] }, // 同花
  { main: [[4, '三条'], [3, '对子']] },
  { main: [[4, '四条']], kick: [3] },
  { main: [[4, '最大的那张']] },
];
const WHEEL_NOTE = 'A-2-3-4-5 里 A 当 1 用，是最小的顺子。';

// 两手牌（分数 sa、sb）谁大、为什么，给新手看的一句话解释
// 小测验用默认的“左边/右边……大”；摊牌时传入名字：{ a: '阿杰', b: '你', both: '阿杰和你', verb: '赢', five: '各自最好的 5 张' }
export function compareWhy(sa, sb, o = {}) {
  const A = o.a ?? '左边', B = o.b ?? '右边', both = o.both ?? '两手', V = o.verb ?? '大', five = o.five ?? '5 张的';
  const ca = categoryOf(sa), cb = categoryOf(sb);
  const da = `「${describeScore(sa)}」`, db = `「${describeScore(sb)}」`;
  const wheel = ca === 4 || ca === 8 ? [sa, sb].some((s) => digit(s, 4) === 3) : false;
  if (sa === sb) return `${both}都是${da}，${five}点数完全一样，花色不分大小，平分。`;
  const side = sa > sb ? A : B;
  if (ca !== cb) {
    const [hi, lo] = ca > cb ? [ca, cb] : [cb, ca];
    return `${A}是${da}，${B}是${db}。${CATEGORY_NAMES[hi]}比${CATEGORY_NAMES[lo]}大，所以${side}${V}。`;
  }
  const name = CATEGORY_NAMES[ca];
  const { main = [], kick = [] } = ORDER[ca];
  for (let j = 0; j < main.length; j++) {
    const [pos, what] = main[j];
    const ra = digit(sa, pos), rb = digit(sb, pos);
    if (ra === rb) continue;
    const [x, y] = ra > rb ? [ra, rb] : [rb, ra];
    const same = j ? `${main.slice(0, j).map((m) => `${m[1]}一样（都是 ${RANK_LABEL[digit(sa, m[0])]}）`).join('，')}，` : '';
    return `${both}都是${name}，${same}比${what}：${A} ${RANK_LABEL[ra]}，${B} ${RANK_LABEL[rb]}，${RANK_LABEL[x]} 比 ${RANK_LABEL[y]} 大，所以${side}${V}。` + (wheel ? WHEEL_NOTE : '');
  }
  const la = kick.map((p) => RANK_LABEL[digit(sa, p)]), lb = kick.map((p) => RANK_LABEL[digit(sb, p)]);
  const i = kick.findIndex((p) => digit(sa, p) !== digit(sb, p));
  const [x, y] = sa > sb ? [la[i], lb[i]] : [lb[i], la[i]];
  const head = main.length ? `${both}都是${da}，就比剩下的 ${kick.length} 张（踢脚）` : `${both}都是${name}，就从大到小一张张比`;
  const step = kick.length === 1 ? `${x} 比 ${y} 大` : i ? `前 ${i} 张一样，第 ${i + 1} 张 ${x} 比 ${y} 大` : `最大的一张 ${x} 比 ${y} 大`;
  return `${head}：${A} ${la.join('、')}，${B} ${lb.join('、')}。${step}，所以${side}${V}。`;
}

// 找出组成最大牌型的 5 张牌（只在摊牌显示时用，不追求速度）
export function bestFive(cards) {
  const target = evaluate(cards);
  const n = cards.length;
  if (n <= 5) return cards.slice();
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            if (evaluate(five) === target) return five;
          }
  return cards.slice(0, 5);
}

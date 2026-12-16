// 起手牌分类、范围记号解析、位置开池表
import { rankOf, suitOf, RANKS } from '../engine/cards.js';
import { PREFLOP } from './preflop-table.js';

// 169 类起手牌，按 KEYS[i] 编号
export const KEYS = [];
for (let hi = 12; hi >= 0; hi--)
  for (let lo = hi; lo >= 0; lo--) {
    if (hi === lo) KEYS.push(RANKS[hi] + RANKS[lo]);
    else KEYS.push(RANKS[hi] + RANKS[lo] + 's', RANKS[hi] + RANKS[lo] + 'o');
  }
export const KEY_INDEX = Object.fromEntries(KEYS.map((k, i) => [k, i]));
export const TOP = Float32Array.from(KEYS, (k) => PREFLOP[k][2]); // 排名百分位
export const EQ1 = Float32Array.from(KEYS, (k) => PREFLOP[k][0]);

export function classKey(c1, c2) {
  let a = rankOf(c1), b = rankOf(c2);
  if (a < b) [a, b] = [b, a];
  if (a === b) return RANKS[a] + RANKS[b];
  return RANKS[a] + RANKS[b] + (suitOf(c1) === suitOf(c2) ? 's' : 'o');
}

// 52×52 查表，蒙特卡洛内层用
export const CLASS_OF = new Int16Array(52 * 52);
for (let i = 0; i < 52; i++)
  for (let j = 0; j < 52; j++) if (i !== j) CLASS_OF[i * 52 + j] = KEY_INDEX[classKey(i, j)];

export const comboCount = (key) => (key.length === 2 ? 6 : key[2] === 's' ? 4 : 12);

// 解析 "22+, A2s+, KTo+, T9s, AK, JJ-88" 这类记号，返回 Float32Array(169) 权重
export function parseRange(text, weight = 1, into) {
  const w = into || new Float32Array(169);
  const set = (k) => { if (k in KEY_INDEX) w[KEY_INDEX[k]] = Math.max(w[KEY_INDEX[k]], weight); };
  for (let part of text.split(',')) {
    part = part.trim();
    if (!part) continue;
    const plus = part.endsWith('+');
    if (plus) part = part.slice(0, -1);
    const [from, to] = part.split('-');
    const hi = RANKS.indexOf(from[0]);
    const lo = RANKS.indexOf(from[1]);
    const kind = from[2] || '';
    if (hi === lo) {
      const end = to ? RANKS.indexOf(to[0]) : plus ? 12 : hi;
      const [a, b] = end >= hi ? [hi, end] : [end, hi];
      for (let r = a; r <= b; r++) set(RANKS[r] + RANKS[r]);
      continue;
    }
    const kinds = kind ? [kind] : ['s', 'o'];
    let a = lo, b = lo;
    if (plus) b = hi - 1;
    if (to) { const e = RANKS.indexOf(to[1]); a = Math.min(lo, e); b = Math.max(lo, e); }
    for (let r = a; r <= b; r++) for (const k of kinds) set(RANKS[hi] + RANKS[r] + k);
  }
  return w;
}

export function rangeFromTop(maxTop, weight = 1, minTop = 0, into) {
  const w = into || new Float32Array(169);
  for (let i = 0; i < 169; i++) if (TOP[i] <= maxTop && TOP[i] > minTop) w[i] = Math.max(w[i], weight);
  return w;
}

export function rangePercent(w) {
  let c = 0;
  for (let i = 0; i < 169; i++) c += w[i] * comboCount(KEYS[i]);
  return c / 1326;
}

// 位置开池表：参考常见 6 人桌 100BB 开池表整理的简化版（不是求解器输出）
export const CHARTS = {
  NIT: '77+, ATs+, KQs, AQo+',
  UTG: '22+, A2s+, K9s+, QTs+, JTs, T9s, 98s, ATo+, KJo+',
  HJ: '22+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, A9o+, KTo+, QJo',
  CO: '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, A7o+, A5o, KTo+, QTo+, JTo',
  SB: '22+, A2s+, K2s+, Q5s+, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, A2o+, K9o+, QTo+, JTo',
  BTN: '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o, 98o',
  HU: '22+, A2s+, K2s+, Q2s+, J4s+, T5s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o+, K5o+, Q7o+, J8o+, T8o+, 98o, 87o',
};
export const CHART_ORDER = ['NIT', 'UTG', 'HJ', 'CO', 'SB', 'BTN', 'HU'];
export const CHART_W = Object.fromEntries(Object.entries(CHARTS).map(([k, v]) => [k, parseRange(v)]));

export const POS_NAMES = {
  UTG: '枪口位', HJ: '劫持位', CO: '关煞位', BTN: '按钮位', SB: '小盲位', BB: '大盲位',
};

// 根据庄位算出每个在局座位的位置名
export function positions(view) {
  const N = view.players.length;
  const seats = [];
  for (let i = 1; i <= N; i++) {
    const s = (view.button + i) % N;
    if (!view.players[s].out) seats.push(s);
  } // seats 从庄位左手边开始，最后一个是庄位
  const out = {};
  const k = seats.length;
  if (k === 2) {
    out[view.button] = 'BTN';
    out[seats[0] === view.button ? seats[1] : seats[0]] = 'BB';
    return out;
  }
  out[seats[k - 1]] = 'BTN';
  out[seats[0]] = 'SB';
  out[seats[1]] = 'BB';
  const rest = seats.slice(2, k - 1); // 枪口 … 关煞
  const names = ['CO', 'HJ', 'UTG'];
  for (let i = rest.length - 1, j = 0; i >= 0; i--, j++) out[rest[i]] = names[Math.min(j, 2)];
  return out;
}

// 某位置、某风格使用的开池表
export function openChart(pos, headsUp, shift = 0) {
  let base = headsUp && (pos === 'BTN' || pos === 'SB') ? 'HU' : pos === 'BB' ? 'BTN' : pos;
  const i = Math.max(0, Math.min(CHART_ORDER.length - 1, CHART_ORDER.indexOf(base) + shift));
  return CHART_ORDER[i];
}

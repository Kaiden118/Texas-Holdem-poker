// 牌的表示：0..51 的整数。rank = c >> 2（0 代表 2，12 代表 A），suit = c & 3。
// 纯函数，浏览器和 Node（以后的联网服务器）都能直接用。

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc'; // 黑桃 红心 方块 梅花
export const SUIT_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };
export const RANK_LABEL = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export const rankOf = (c) => c >> 2;
export const suitOf = (c) => c & 3;
export const makeCard = (rank, suit) => (rank << 2) | suit;

export function cardToString(c) {
  return RANKS[rankOf(c)] + SUITS[suitOf(c)];
}

export function parseCard(str) {
  const r = RANKS.indexOf(str[0].toUpperCase());
  const s = SUITS.indexOf(str[1].toLowerCase());
  if (r < 0 || s < 0 || str.length !== 2) throw new Error('无法识别的牌：' + str);
  return makeCard(r, s);
}

export const parseCards = (str) => str.trim().split(/\s+/).filter(Boolean).map(parseCard);

// 给人看的写法，例如 "A♠"、"10♥"
export function cardLabel(c) {
  return RANK_LABEL[rankOf(c)] + SUIT_SYMBOL[SUITS[suitOf(c)]];
}

export function fullDeck() {
  const d = [];
  for (let c = 0; c < 52; c++) d.push(c);
  return d;
}

// mulberry32：小而快的可复现随机数。牌局状态只存种子，方便快照与复盘。
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(...parts) {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 0x9e3779b9;
  }
  return h >>> 0;
}

export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}

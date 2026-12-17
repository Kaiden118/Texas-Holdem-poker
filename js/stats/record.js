// 战绩：每打完一手记一条，每局开始和结束各记一次对手阵容和结果；打开“战绩”页时用全部记录现算。
// 浏览器、本地服务器（SQLite）、claude.ai 的数据库都用这里的格式和校验，服务器也 import 这个文件。
import { positions } from '../ai/ranges.js';

export const STYLE_KEYS = ['pro', 'tag', 'lag', 'station', 'rock'];
export const POS_KEYS = ['BTN', 'CO', 'HJ', 'UTG', 'SB', 'BB'];
const RESULTS = ['win', 'lose'];
const MODES = ['play', 'practice', 'online'];

export function newGameId(now = Date.now()) {
  return now.toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

// 一局的基本信息：哪天开始、对手是谁、最后赢了还是输了（没打完是 null）
export function gameMeta(g, { id, t0, mode = 'play', result = null, t = Date.now() }) {
  return {
    id,
    t0,
    t1: t,
    mode,
    bb: g.bb,
    chips: g.players[0].chips + g.players[0].committed, // 只用来显示，不参与计算
    result,
    revealed: !!g.revealed || !!result,
    opps: g.players.slice(1).filter((p) => p.kind !== 'open').map((p) => ({ name: p.name, style: p.style, secret: !!p.secret, brain: p.brain || 'rule' })), // 联机的空座不算对手；真人朋友的 brain 是 'human'
  };
}

// 一手牌的记录：在这手结束（stage === 'complete'）时调用，你坐 0 号位
export function handRecord(g, { gameId, decisions = [], t = Date.now() }) {
  const me = g.players[0];
  const mine = g.log.filter((e) => e.t === 'act' && e.seat === 0);
  const pre = mine.filter((e) => e.stage === 'preflop');
  const foldedPre = pre.some((e) => e.a === 'fold');
  const sd = !!(g.results && g.results.showdown && !me.folded);
  const won = (g.results && g.results.won && g.results.won[0]) || 0;
  return {
    id: gameId + ':' + g.handNo,
    game: gameId,
    no: g.handNo,
    t,
    bb: g.bb,
    n: g.players.filter((p) => !p.out).length,
    pos: positions(g)[0] || null,
    net: won - me.committed,
    // 主动入池 / 翻牌前加注：只算你在翻牌前有机会行动的手（大家都弃牌给你的大盲、盲注就全下的不算）
    vpip: pre.length ? pre.some((e) => e.a === 'call' || e.a === 'raise' || e.a === 'bet') : null,
    pfr: pre.length ? pre.some((e) => e.a === 'raise' || e.a === 'bet') : null,
    flop: !foldedPre && g.log.some((e) => e.t === 'street' && e.stage === 'flop'),
    sd,
    sdWon: sd && won > 0,
    vs: sd ? g.players.filter((p) => p.seat !== 0 && p.shown).map((p) => ({ s: p.style, x: p.secret ? 1 : 0 })) : [],
    dn: decisions.length,
    ds: decisions.reduce((a, d) => a + d.result.score, 0),
    bad: decisions.filter((d) => d.result.grade === 'mistake' || d.result.grade === 'blunder').length,
  };
}

// ---------- 校验：存进数据库之前，只留认识的字段 ----------
const ID_RE = /^[A-Za-z0-9_.~@+:-]{1,80}$/;
const id = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : null);
const int = (v, lo = -Number.MAX_SAFE_INTEGER, hi = Number.MAX_SAFE_INTEGER) => (Number.isSafeInteger(v) && v >= lo && v <= hi ? v : null);
const tri = (v) => (v === true || v === false ? v : null);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

export function cleanHand(x) {
  if (!x || typeof x !== 'object') return null;
  const h = {
    id: id(x.id), game: id(x.game), no: int(x.no, 1), t: int(x.t, 0), bb: int(x.bb, 1), n: int(x.n, 2, 10),
    pos: POS_KEYS.includes(x.pos) ? x.pos : null, net: int(x.net),
    vpip: tri(x.vpip), pfr: tri(x.pfr), flop: x.flop === true, sd: x.sd === true, sdWon: x.sd === true && x.sdWon === true,
    vs: Array.isArray(x.vs) ? x.vs.slice(0, 9).filter((o) => o && STYLE_KEYS.includes(o.s)).map((o) => ({ s: o.s, x: o.x ? 1 : 0 })) : [],
    dn: int(x.dn, 0, 200) ?? 0, ds: int(x.ds, 0, 20000) ?? 0, bad: int(x.bad, 0, 200) ?? 0,
  };
  if (!h.id || !h.game || h.no == null || h.t == null || h.bb == null || h.net == null || h.n == null) return null;
  if (h.ds > h.dn * 100 || h.bad > h.dn) return null;
  return h;
}

export function cleanGame(x) {
  if (!x || typeof x !== 'object') return null;
  const g = {
    id: id(x.id), t0: int(x.t0, 0), t1: int(x.t1, 0), mode: MODES.includes(x.mode) ? x.mode : 'play',
    bb: int(x.bb, 1), chips: int(x.chips, 0), result: RESULTS.includes(x.result) ? x.result : null, revealed: x.revealed === true,
    opps: Array.isArray(x.opps)
      ? x.opps.slice(0, 9).map((o) => ({ name: text(o && o.name, 24), style: STYLE_KEYS.includes(o && o.style) ? o.style : null, secret: !!(o && o.secret), brain: text(o && o.brain, 40) || 'rule' }))
      : [],
  };
  if (!g.id || g.t0 == null || g.bb == null) return null;
  if (g.t1 == null || g.t1 < g.t0) g.t1 = g.t0;
  return g;
}

// 同一局先后存了两次（比如开局时一次、结束时一次）：结果和揭晓只会从无到有，不会被旧的覆盖
export function mergeGame(a, b) {
  if (!a) return b;
  if (!b) return a;
  return { ...a, ...b, t0: Math.min(a.t0, b.t0), t1: Math.max(a.t1, b.t1), result: b.result ?? a.result, revealed: a.revealed || b.revealed, opps: b.opps.length ? b.opps : a.opps };
}

// ---------- 汇总 ----------
const ratio = (a, b) => (b ? a / b : null);
const byTime = (a, b) => a.t - b.t || (a.game < b.game ? -1 : a.game > b.game ? 1 : a.no - b.no);

export function summarize(games, hands) {
  hands = hands.slice().sort(byTime);
  const metas = new Map(games.map((g) => [g.id, g]));
  // 随机座位的风格：那一局结束（揭晓）前一律算“随机”
  const styleOf = (h, o) => (o.x && !metas.get(h.game)?.revealed ? 'random' : o.s);

  const n = hands.length;
  let netBB = 0, won = 0, lost = 0, dn = 0, ds = 0, bad = 0;
  let vpipN = 0, vpipY = 0, pfrY = 0, flop = 0, sd = 0, sdWon = 0;
  const pos = Object.fromEntries(POS_KEYS.map((k) => [k, { n: 0, netBB: 0 }]));
  const vs = {};
  const curve = [];
  const perGame = new Map();
  for (const h of hands) {
    const bb = h.net / h.bb;
    netBB += bb;
    curve.push(netBB);
    if (h.net > 0) won++;
    else if (h.net < 0) lost++;
    dn += h.dn; ds += h.ds; bad += h.bad;
    if (h.vpip !== null) { vpipN++; if (h.vpip) vpipY++; if (h.pfr) pfrY++; }
    if (h.flop) flop++;
    if (h.sd) {
      sd++;
      if (h.sdWon) sdWon++;
      const res = h.net > 0 ? 'win' : h.net < 0 ? 'lose' : 'tie';
      for (const s of new Set(h.vs.map((o) => styleOf(h, o)))) {
        const v = (vs[s] ||= { n: 0, win: 0, lose: 0, tie: 0 });
        v.n++;
        v[res]++;
      }
    }
    if (h.pos && pos[h.pos]) { pos[h.pos].n++; pos[h.pos].netBB += bb; }
    const pg = perGame.get(h.game) || { hands: 0, netBB: 0, dn: 0, ds: 0, bad: 0, first: h.t, last: h.t };
    pg.hands++; pg.netBB += bb; pg.dn += h.dn; pg.ds += h.ds; pg.bad += h.bad; pg.last = h.t;
    perGame.set(h.game, pg);
  }
  for (const p of Object.values(pos)) p.bb100 = p.n ? (p.netBB / p.n) * 100 : null;

  // 每局一行：有开局信息的用开局信息；只有手牌记录的（比如开局信息没存上）也列出来
  const ids = new Set([...metas.keys(), ...perGame.keys()]);
  const list = [...ids].map((gid) => {
    const m = metas.get(gid);
    const pg = perGame.get(gid) || { hands: 0, netBB: 0, dn: 0, ds: 0, bad: 0, first: m?.t0 ?? 0, last: m?.t1 ?? 0 };
    return {
      id: gid,
      t0: m?.t0 ?? pg.first,
      t1: Math.max(m?.t1 ?? 0, pg.last),
      mode: m?.mode ?? 'play',
      result: m?.result ?? null,
      opps: (m?.opps ?? []).map((o) => ({ name: o.name, style: o.secret && !m.revealed ? 'random' : o.style, brain: o.brain })),
      hands: pg.hands,
      netBB: pg.netBB,
      acc: ratio(pg.ds, pg.dn),
      dn: pg.dn,
      bad: pg.bad,
    };
  }).filter((g) => g.hands > 0 || g.result).sort((a, b) => b.t0 - a.t0);

  const finished = list.filter((g) => g.result);
  return {
    hands: n,
    won,
    lost,
    winRate: ratio(won, n),
    netBB,
    bb100: n ? (netBB / n) * 100 : null,
    vpip: ratio(vpipY, vpipN),
    pfr: ratio(pfrY, vpipN),
    vpipBase: vpipN,
    wtsd: ratio(sd, flop),
    wsd: ratio(sdWon, sd),
    showdowns: sd,
    flops: flop,
    decisions: dn,
    accuracy: ratio(ds, dn),
    mistakes: bad,
    pos,
    vs,
    curve,
    games: list,
    matches: { played: finished.length, won: finished.filter((g) => g.result === 'win').length, lost: finished.filter((g) => g.result === 'lose').length },
    // 每局的决策准确率，按时间先后：看是不是越打越好
    accTrend: list.filter((g) => g.dn > 0).slice().reverse().map((g) => ({ id: g.id, t0: g.t0, acc: g.acc, dn: g.dn })),
  };
}

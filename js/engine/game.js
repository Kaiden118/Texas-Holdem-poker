// 无限注德州扑克规则引擎。
// 设计要点：
//  1. 状态是纯 JSON，可整体快照、存档，以后可以原样放到服务器上跑；
//  2. 所有改动都通过 startHand / applyAction / advance 进行；
//  3. 机器人和助手只拿 viewFor(state, seat)，看不到别人的底牌和牌堆。
import { fullDeck, shuffle, mulberry32, hashSeed, parseCard } from './cards.js';
import { evaluate, describeScore, bestFive } from './evaluator.js';

export const STREETS = ['preflop', 'flop', 'turn', 'river'];
export const STREET_NAMES = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌' };

export function createGame({ players, sb = 10, bb = 20, seed } = {}) {
  if (!players || players.length < 2) throw new Error('至少需要 2 名玩家');
  return {
    v: 1,
    sb,
    bb,
    seed: seed ?? Math.floor(Math.random() * 2 ** 31),
    handNo: 0,
    button: -1,
    sbSeat: -1,
    bbSeat: -1,
    players: players.map((p, i) => ({
      seat: i,
      id: p.id ?? 'p' + i,
      name: p.name ?? '玩家' + (i + 1),
      kind: p.kind ?? 'bot',
      style: p.style ?? null,
      brain: p.brain ?? null, // 'rule' | 'page-claude' | 'srv:<id>'：这个座位由谁来做决定
      secret: !!p.secret, // 风格对别人保密（"随机"座位），直到 state.revealed
      chips: p.chips ?? 2000,
      hole: [],
      bet: 0,
      committed: 0,
      folded: false,
      allIn: false,
      acted: false,
      actedAt: 0,
      out: (p.chips ?? 2000) <= 0,
      shown: false,
      handScore: null,
      handName: null,
      best5: null,
      lastAction: null,
    })),
    stage: 'idle',
    board: [],
    deck: [],
    deckPos: 0,
    toAct: -1,
    currentBet: 0,
    minRaise: bb,
    raiseCount: 0,
    lastAggressor: -1,
    roundOver: false,
    log: [],
    results: null,
  };
}

const n = (s) => s.players.length;

export function nextSeat(state, from, pred) {
  const N = n(state);
  for (let i = 1; i <= N; i++) {
    const s = (from + i + N) % N;
    if (pred(state.players[s])) return s;
  }
  return -1;
}

const inHand = (p) => !p.out;
const canAct = (p) => !p.out && !p.folded && !p.allIn;
const live = (p) => !p.out && !p.folded;

export function seatsWithChips(state) {
  return state.players.filter((p) => p.chips > 0).length;
}

export function canStartHand(state) {
  return seatsWithChips(state) >= 2;
}

function toCard(c) {
  return typeof c === 'string' ? parseCard(c) : c;
}

// 按发牌顺序固定某些位置的牌（教程用），其余随机
function buildDeck(rng, order, rig) {
  const deck = shuffle(fullDeck(), rng);
  if (!rig) return deck;
  const N = order.length;
  const fixed = new Map();
  order.forEach((seat, j) => {
    const h = rig.holes && rig.holes[seat];
    if (h) h.forEach((c, k) => c != null && fixed.set(k * N + j, toCard(c)));
  });
  const bpos = [1, 2, 3, 5, 7].map((x) => 2 * N + x);
  (rig.board || []).forEach((c, i) => c != null && fixed.set(bpos[i], toCard(c)));
  const used = new Set(fixed.values());
  if (used.size !== fixed.size) throw new Error('预设牌里有重复的牌');
  const rest = deck.filter((c) => !used.has(c));
  const out = [];
  let ri = 0;
  for (let i = 0; i < 52; i++) out.push(fixed.has(i) ? fixed.get(i) : rest[ri++]);
  return out;
}

function draw(state) {
  return state.deck[state.deckPos++];
}

function put(state, p, amount) {
  const a = Math.min(amount, p.chips);
  p.chips -= a;
  p.bet += a;
  p.committed += a;
  if (p.chips === 0) p.allIn = true;
  return a;
}

// opts.button：指定庄位；opts.rig：{ holes: {seat: ['As','Kd']}, board: ['Ks','7h','2c','9d','4s'] }
export function startHand(state, opts = {}) {
  if (!canStartHand(state)) throw new Error('有筹码的玩家不足 2 人');
  state.handNo++;
  for (const p of state.players) {
    p.out = p.chips <= 0;
    p.hole = [];
    p.bet = 0;
    p.committed = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.actedAt = 0;
    p.shown = false;
    p.handScore = null;
    p.handName = null;
    p.best5 = null;
    p.lastAction = null;
  }
  state.board = [];
  state.log = [];
  state.results = null;
  state.currentBet = 0;
  state.minRaise = state.bb;
  state.raiseCount = 0;
  state.lastAggressor = -1;
  state.roundOver = false;

  if (opts.button != null && inHand(state.players[opts.button])) state.button = opts.button;
  else state.button = nextSeat(state, state.button < 0 ? -1 : state.button, inHand);

  const active = state.players.filter(inHand).length;
  if (active === 2) {
    state.sbSeat = state.button; // 单挑时庄位就是小盲
    state.bbSeat = nextSeat(state, state.button, inHand);
  } else {
    state.sbSeat = nextSeat(state, state.button, inHand);
    state.bbSeat = nextSeat(state, state.sbSeat, inHand);
  }

  const order = [];
  let s = state.sbSeat;
  for (let i = 0; i < active; i++) {
    order.push(s);
    s = nextSeat(state, s, inHand);
  }
  const rng = mulberry32(hashSeed(state.seed, state.handNo));
  state.deck = buildDeck(rng, order, opts.rig);
  state.deckPos = 0;
  for (let k = 0; k < 2; k++) for (const seat of order) state.players[seat].hole.push(draw(state));

  state.stage = 'preflop';
  const sbP = state.players[state.sbSeat];
  const bbP = state.players[state.bbSeat];
  state.log.push({ t: 'blind', seat: sbP.seat, amount: put(state, sbP, state.sb), kind: 'sb' });
  state.log.push({ t: 'blind', seat: bbP.seat, amount: put(state, bbP, state.bb), kind: 'bb' });
  state.currentBet = state.bb;
  state.toAct = state.bbSeat;
  progress(state);
  return state;
}

export function totalPot(state) {
  return state.players.reduce((a, p) => a + p.committed, 0);
}

export function legalActions(state) {
  if (state.toAct < 0 || state.roundOver || state.stage === 'complete' || state.stage === 'idle') return null;
  const p = state.players[state.toAct];
  const toCall = Math.max(0, state.currentBet - p.bet);
  const callAmount = Math.min(toCall, p.chips);
  const othersCanAct = state.players.some((o) => o !== p && canAct(o));
  const reopened = !p.acted || p.actedAt < state.raiseCount;
  const canRaise = p.chips > toCall && othersCanAct && reopened;
  const maxTo = p.bet + p.chips;
  const minTo = Math.min(state.currentBet + state.minRaise, maxTo);
  return {
    seat: p.seat,
    toCall,
    canCheck: toCall === 0,
    canCall: toCall > 0,
    callAmount,
    callIsAllIn: toCall > 0 && callAmount === p.chips,
    canRaise,
    isBet: state.currentBet === 0,
    minTo: canRaise ? minTo : null,
    maxTo: canRaise ? maxTo : null,
    pot: totalPot(state),
    currentBet: state.currentBet,
    myBet: p.bet,
    chips: p.chips,
  };
}

// action: { type: 'fold'|'check'|'call'|'raise', amount }，amount 表示"加注到"的总额
export function applyAction(state, seat, action) {
  const la = legalActions(state);
  if (!la) throw new Error('现在不能行动');
  if (seat !== state.toAct) throw new Error('还没轮到该玩家');
  const p = state.players[seat];
  const type = action.type;
  let entry;
  if (type === 'fold') {
    p.folded = true;
    entry = { t: 'act', seat, a: 'fold' };
  } else if (type === 'check') {
    if (!la.canCheck) throw new Error('面对下注不能过牌');
    entry = { t: 'act', seat, a: 'check' };
  } else if (type === 'call') {
    if (!la.canCall) throw new Error('没有需要跟的注');
    const paid = put(state, p, la.toCall);
    entry = { t: 'act', seat, a: 'call', amount: paid, to: p.bet, allIn: p.allIn };
  } else if (type === 'raise') {
    if (!la.canRaise) throw new Error('现在不能加注');
    const to = Math.floor(Number(action.amount));
    if (!Number.isFinite(to)) throw new Error('加注金额无效');
    if (to > la.maxTo) throw new Error('筹码不够');
    if (to < la.minTo) throw new Error(`最少要加注到 ${la.minTo}`);
    const wasBet = state.currentBet === 0;
    const increment = to - state.currentBet;
    put(state, p, to - p.bet);
    if (increment >= state.minRaise) {
      state.minRaise = increment;
      state.raiseCount++;
    } // 不足一次完整加注的全下：不重新开放加注
    state.currentBet = to;
    state.lastAggressor = seat;
    entry = { t: 'act', seat, a: wasBet ? 'bet' : 'raise', to, allIn: p.allIn };
  } else {
    throw new Error('未知动作：' + type);
  }
  p.acted = true;
  p.actedAt = state.raiseCount;
  p.lastAction = entry.a;
  entry.stage = state.stage;
  state.log.push(entry);
  progress(state);
  return state;
}

function progress(state) {
  const alive = state.players.filter(live);
  if (alive.length === 1) return awardUncontested(state, alive[0]);
  const next = nextSeat(state, state.toAct, (p) => canAct(p) && (!p.acted || p.bet < state.currentBet));
  if (next >= 0) {
    state.toAct = next;
    state.roundOver = false;
    return;
  }
  state.toAct = -1;
  state.roundOver = true;
}

// 一轮下注结束后调用：发下一条街，或摊牌
export function advance(state) {
  if (!state.roundOver || state.stage === 'complete') return state;
  for (const p of state.players) {
    p.bet = 0;
    p.acted = false;
    p.actedAt = 0;
    if (!p.folded && !p.allIn) p.lastAction = null;
  }
  state.currentBet = 0;
  state.minRaise = state.bb;
  state.raiseCount = 0;
  if (state.stage === 'river') return showdown(state);
  const idx = STREETS.indexOf(state.stage);
  const street = STREETS[idx + 1];
  draw(state); // 烧牌
  const cards = [];
  const k = street === 'flop' ? 3 : 1;
  for (let i = 0; i < k; i++) cards.push(draw(state));
  state.board.push(...cards);
  state.stage = street;
  state.log.push({ t: 'street', stage: street, cards });
  const actors = state.players.filter(canAct);
  if (actors.length <= 1) {
    state.toAct = -1;
    state.roundOver = true; // 其余人已全下，直接发完公共牌
    return state;
  }
  state.roundOver = false;
  state.toAct = nextSeat(state, state.button, canAct);
  return state;
}

function awardUncontested(state, winner) {
  const amount = totalPot(state);
  winner.chips += amount;
  state.toAct = -1;
  state.roundOver = false;
  state.stage = 'complete';
  state.results = {
    showdown: false,
    pots: [{ amount, winners: [winner.seat], eligible: [winner.seat], handName: null }],
    won: { [winner.seat]: amount },
  };
  state.log.push({ t: 'win', seat: winner.seat, amount, showdown: false });
  finishHand(state);
  return state;
}

export function computePots(players) {
  const alive = players.filter(live);
  const levels = [...new Set(alive.map((p) => p.committed).filter((c) => c > 0))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const L of levels) {
    let amount = 0;
    for (const p of players) amount += Math.max(0, Math.min(p.committed, L) - prev);
    const eligible = alive.filter((p) => p.committed >= L).map((p) => p.seat);
    const last = pots[pots.length - 1];
    if (last && last.eligible.join() === eligible.join()) last.amount += amount;
    else if (amount > 0) pots.push({ amount, eligible });
    prev = L;
  }
  let extra = 0;
  for (const p of players) extra += Math.max(0, p.committed - prev);
  if (extra > 0 && pots.length) pots[pots.length - 1].amount += extra;
  return pots;
}

function showdown(state) {
  state.toAct = -1;
  state.roundOver = false;
  const alive = state.players.filter(live);
  for (const p of alive) {
    const all = p.hole.concat(state.board);
    p.handScore = evaluate(all);
    p.handName = describeScore(p.handScore);
    p.best5 = bestFive(all);
    p.shown = true;
  }
  const pots = computePots(state.players);
  const won = {};
  const N = n(state);
  for (const pot of pots) {
    const best = Math.max(...pot.eligible.map((s) => state.players[s].handScore));
    let winners = pot.eligible.filter((s) => state.players[s].handScore === best);
    // 余下的零头从庄位左手边开始依次分
    winners = winners.sort((a, b) => ((a - state.button - 1 + N) % N) - ((b - state.button - 1 + N) % N));
    const share = Math.floor(pot.amount / winners.length);
    let rem = pot.amount - share * winners.length;
    for (const s of winners) {
      const amt = share + (rem-- > 0 ? 1 : 0);
      state.players[s].chips += amt;
      won[s] = (won[s] || 0) + amt;
    }
    pot.winners = winners;
    pot.handName = pot.eligible.length > 1 ? state.players[winners[0]].handName : null;
  }
  state.results = { showdown: true, pots, won };
  for (const s of Object.keys(won)) state.log.push({ t: 'win', seat: +s, amount: won[s], showdown: true });
  state.stage = 'complete';
  finishHand(state);
  return state;
}

function finishHand(state) {
  for (const p of state.players) {
    p.bet = 0;
    if (p.chips <= 0) p.chips = 0;
  }
}

// 给某个座位看的视图：隐藏别人的底牌（摊牌亮出的除外）、牌堆和种子
export function viewFor(state, seat) {
  const v = JSON.parse(JSON.stringify(state));
  delete v.deck;
  delete v.deckPos;
  delete v.seed;
  for (const p of v.players) {
    const visible = p.seat === seat || (state.stage === 'complete' && p.shown);
    // 保密座位的风格：别人（真人、助手、其他机器人、模型）都看不到，揭晓前一直如此
    if (p.secret && p.seat !== seat && !state.revealed) p.style = null;
    if (!visible) {
      p.hole = p.hole.map(() => null);
      p.handScore = null;
      p.handName = null;
      p.best5 = null;
    }
  }
  v.viewer = seat;
  return v;
}

// 把机器人或大模型给出的"意图"修正成合法动作，避免一个错误卡死牌局
export function normalizeAction(state, action) {
  const la = legalActions(state);
  if (!la) return null;
  const type = String(action && action.type || '').toLowerCase();
  const fallback = la.canCheck ? { type: 'check' } : { type: 'fold' };
  if (type === 'fold') return la.canCheck ? { type: 'check' } : { type: 'fold' };
  if (type === 'check') return la.canCheck ? { type: 'check' } : { type: 'fold' };
  if (type === 'call') return la.canCheck ? { type: 'check' } : { type: 'call' };
  if (type === 'raise' || type === 'bet' || type === 'allin' || type === 'all-in') {
    if (!la.canRaise) return la.canCheck ? { type: 'check' } : { type: 'call' };
    let to = type.startsWith('all') ? la.maxTo : Math.round(Number(action.amount));
    if (!Number.isFinite(to)) to = la.minTo;
    to = Math.max(la.minTo, Math.min(la.maxTo, to));
    return { type: 'raise', amount: to };
  }
  return fallback;
}

export { STREETS as STAGES };

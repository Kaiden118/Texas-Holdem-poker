// 决策：机器人和对局助手共用同一套分析，只是风格参数不同。
// 机器人带随机性（诈唬频率等），助手用确定性的"均衡型"给建议并写出理由。
import { legalActions, totalPot } from '../engine/game.js';
import { describeScore, evaluate } from '../engine/evaluator.js';
import { rankOf, suitOf, RANK_LABEL, cardLabel } from '../engine/cards.js';
import {
  KEY_INDEX, TOP, CHART_W, POS_NAMES, classKey, positions, openChart, parseRange, rangeFromTop, rangePercent,
} from './ranges.js';
import { equityVsRanges, draws as findDraws, strengthLevel } from './equity.js';

export const STYLES = {
  pro: { name: '均衡型', desc: '按位置开池，按胜率和底池赔率决策，偶尔诈唬', shift: 0, aggr: 0.65, bluff: 0.1, sticky: 0, loose: 1 },
  tag: { name: '稳健型', desc: '只玩好牌，一旦入池就打得很凶', shift: -1, aggr: 0.75, bluff: 0.06, sticky: 0, loose: 0.85 },
  lag: { name: '激进型', desc: '入池多、加注多、敢诈唬', shift: 1, aggr: 0.9, bluff: 0.22, sticky: 0.03, loose: 1.35 },
  station: { name: '跟注站', desc: '什么牌都爱跟，很少加注，几乎不弃牌', shift: 2, aggr: 0.2, bluff: 0.02, sticky: 0.12, loose: 1.7, limper: true },
  rock: { name: '紧弱型', desc: '只玩超强的牌，被加注就容易弃牌', shift: -2, aggr: 0.4, bluff: 0.01, sticky: -0.05, loose: 0.6 },
};

const POST_ORDER = ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN'];
const pct = (x) => Math.round(x * 100) + '%';

// ---------- 读牌局记录 ----------
function preflopSummary(view) {
  const per = {};
  let level = 0;
  let openerSeat = -1;
  let lastRaiser = -1;
  const limpers = [];
  for (const e of view.log) {
    if (e.t !== 'act' || e.stage !== 'preflop') continue;
    if (e.a === 'raise' || e.a === 'bet') {
      level++;
      per[e.seat] = level === 1 ? 'open' : level === 2 ? '3bet' : '4bet';
      if (level === 1) openerSeat = e.seat;
      lastRaiser = e.seat;
    } else if (e.a === 'call') {
      if (level === 0) {
        per[e.seat] = e.seat === view.sbSeat ? 'complete' : 'limp';
        limpers.push(e.seat);
      } else per[e.seat] = level === 1 ? (e.seat === view.bbSeat ? 'defend' : 'callOpen') : level === 2 ? 'call3bet' : 'call4bet';
    } else if (e.a === 'check') per[e.seat] = 'check';
    else if (e.a === 'fold') per[e.seat] = 'fold';
  }
  return { per, level, openerSeat, lastRaiser, limpers };
}

function postSummary(view, seat) {
  let s = 'none';
  for (const e of view.log) {
    if (e.t !== 'act' || e.seat !== seat || e.stage === 'preflop') continue;
    if (e.a === 'bet' || e.a === 'raise') return 'aggr';
    if (e.a === 'call') s = 'call';
    else if (e.a === 'check' && s === 'none') s = 'check';
  }
  return s;
}

const PRE_DESC = {
  open: '开池加注', '3bet': '再加注（3-bet）', '4bet': '又一次再加注', callOpen: '跟注开池', defend: '大盲跟注防守',
  call3bet: '跟注 3-bet', call4bet: '跟注 4-bet', limp: '平跟入池', complete: '小盲补齐', check: '大盲过牌',
};
const POST_DESC = { aggr: '翻牌后主动下注/加注过，范围偏强（也可能在诈唬）', call: '翻牌后跟注过，常是中等牌或听牌', check: '翻牌后一直过牌，范围偏弱' };

function opponentModel(view, p, pos, headsUp, pre) {
  const style = STYLES[p.style] || null;
  const loose = style ? style.loose : 1;
  const act = pre.per[p.seat];
  let w = null;
  if (act === 'open') w = CHART_W[openChart(pos[p.seat], headsUp, style ? style.shift : 0)];
  else if (act === '3bet') { w = rangeFromTop(Math.min(0.15, 0.06 * loose)); parseRange('A5s-A2s', 0.5, w); }
  else if (act === '4bet') w = rangeFromTop(Math.min(0.08, 0.03 * loose));
  else if (act === 'callOpen') { w = rangeFromTop(Math.min(0.6, 0.3 * loose), 1, 0.04); rangeFromTop(0.04, 0.35, 0, w); }
  else if (act === 'defend') { w = rangeFromTop(Math.min(0.8, 0.5 * loose), 1, 0.04); rangeFromTop(0.04, 0.35, 0, w); }
  else if (act === 'call3bet') { w = rangeFromTop(Math.min(0.25, 0.12 * loose), 1, 0.025); rangeFromTop(0.025, 0.5, 0, w); }
  else if (act === 'call4bet') w = rangeFromTop(0.05);
  else if (act === 'limp') { w = rangeFromTop(Math.min(0.9, 0.6 * loose), 1, 0.1); rangeFromTop(0.1, 0.3, 0, w); }
  else if (act === 'complete') w = rangeFromTop(0.8);
  const post = view.stage === 'preflop' ? 'none' : postSummary(view, p.seat);
  const share = w ? rangePercent(w) : 1;
  let desc = act && PRE_DESC[act] ? `${PRE_DESC[act]} → 约前 ${pct(share)} 的牌` : '还没表态，按任意牌估计';
  if (post !== 'none') desc += '；' + POST_DESC[post];
  return { seat: p.seat, name: p.name, weights: w, post, desc, voluntary: !!act && act !== 'fold' };
}

// ---------- 分析 ----------
export function analyze(view, { trials = 900, rng = Math.random } = {}) {
  const la = legalActions(view);
  if (!la || la.seat !== view.viewer) return null;
  const me = view.players[view.viewer];
  const hole = me.hole;
  const board = view.board;
  const pos = positions(view);
  const active = view.players.filter((p) => !p.out);
  const headsUp = active.length === 2;
  const myPos = pos[me.seat];
  const pot = la.pot;
  const toCall = la.toCall;
  const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0;
  const pre = preflopSummary(view);
  const liveOpps = view.players.filter((p) => !p.out && !p.folded && p.seat !== me.seat);
  const models = liveOpps.map((p) => opponentModel(view, p, pos, headsUp, pre));
  const key = classKey(hole[0], hole[1]);
  const top = TOP[KEY_INDEX[key]];
  const effStack = Math.min(me.chips + me.bet, Math.max(...liveOpps.map((p) => p.chips + p.bet)));

  const ctx = {
    view, la, me, hole, board, pos, myPos, headsUp, pot, toCall, potOdds, pre, models, key, top, bb: view.bb,
    stage: view.stage, effStack, stackBB: effStack / view.bb,
  };

  let equityOpps = models;
  if (view.stage === 'preflop') {
    equityOpps = models.filter((m) => m.voluntary);
    if (!equityOpps.length) equityOpps = [];
  }
  if (equityOpps.length) {
    ctx.eqOpps = equityOpps;
    ctx.equity = equityVsRanges({ hole, board, opponents: equityOpps, trials, rng }).equity;
  } else ctx.equity = null;

  if (board.length >= 3) {
    const sc = evaluate(hole.concat(board));
    ctx.made = describeScore(sc);
    ctx.level = strengthLevel(hole, board);
    ctx.draws = findDraws(hole, board);
  }
  // 位置：翻后是否最后行动
  const oppPosIdx = liveOpps.map((p) => POST_ORDER.indexOf(headsUp ? (pos[p.seat] === 'BTN' ? 'BTN' : 'BB') : pos[p.seat]));
  const myIdx = POST_ORDER.indexOf(headsUp ? (myPos === 'BTN' ? 'BTN' : 'BB') : myPos);
  ctx.inPosition = oppPosIdx.every((i) => myIdx > i);
  return ctx;
}

// ---------- 下注尺度 ----------
function roundChips(x, bb) {
  const unit = Math.max(1, Math.round(bb / 2));
  return Math.round(x / unit) * unit;
}
function sizeTo(ctx, to, round = true) {
  const { la, pot } = ctx;
  let t = round ? roundChips(to, ctx.bb) : Math.round(to);
  t = Math.max(la.minTo, Math.min(la.maxTo, t));
  if (la.maxTo - t < pot * 0.3) t = la.maxTo; // 剩下的筹码太少，不如直接全下
  return { type: 'raise', amount: t };
}

export function actionLabel(action, la) {
  if (!action) return '';
  if (action.type === 'fold') return '弃牌';
  if (action.type === 'check') return '过牌';
  if (action.type === 'call') return la.callIsAllIn ? `跟注 ${la.callAmount}（全下）` : `跟注 ${la.callAmount}`;
  const allIn = action.amount === la.maxTo ? '（全下）' : '';
  return (la.isBet ? `下注 ${action.amount}` : `加注到 ${action.amount}`) + allIn;
}

// 起手牌在 169 种里的强弱：前一半说"约前 X%"，后一半说"最弱的约 X%"，免得"前 99%"被误读成好牌
export function rankText(top) {
  return top <= 0.5 ? `排在约前 ${Math.max(1, Math.round(top * 100))}%` : `属于最弱的约 ${Math.max(1, Math.round((1 - top) * 100))}%`;
}

const isPair = (k) => k.length === 2;
const isSuitedConnector = (h) => {
  const a = rankOf(h[0]), b = rankOf(h[1]);
  return suitOf(h[0]) === suitOf(h[1]) && Math.abs(a - b) <= 2;
};

// 跟注需要的胜率。翻前：翻后不一定能把胜率全兑现，按位置折算（realize）；
// 翻后：两头听牌/同花听牌还没到河牌时，补中后还能多赢一些（隐含赔率），放宽 4%。
export function requiredEquity(ctx, style = STYLES.pro) {
  const { la } = ctx;
  if (ctx.stage === 'preflop') {
    // 跟注后不会再有下注（你跟注就全下，或者对手都已全下）：胜率能全部兑现，不打折
    const noMoreBetting = la.callIsAllIn || (ctx.models.length > 0 && ctx.models.every((m) => ctx.view.players[m.seat].allIn));
    if (noMoreBetting) return { need: ctx.potOdds, realize: 1, implied: 0, bigHand: false, hasDraw: false, allIn: true };
    let real = ctx.inPosition ? 0.9 : 0.75;
    const deep = ctx.effStack >= 15 * Math.max(la.toCall, ctx.bb);
    const bigHand = deep && (isPair(ctx.key) || isSuitedConnector(ctx.hole));
    if (bigHand) real += 0.15;
    real += style.sticky * 2;
    const realize = Math.min(1.1, real);
    return { need: ctx.potOdds / realize, realize, implied: 0, bigHand, hasDraw: false };
  }
  const d = ctx.draws || {};
  const hasDraw = !!((d.flush || d.straight) && ctx.stage !== 'river');
  const allInCall = la.callIsAllIn;
  const implied = hasDraw && !allInCall ? 0.04 : 0;
  return { need: Math.max(0, ctx.potOdds - implied - (allInCall ? 0 : style.sticky)), realize: 1, implied, bigHand: false, hasDraw };
}

// ---------- 翻牌前 ----------
function preflop(ctx, style, roll, advice) {
  const { la, key, top, myPos, headsUp, pre, bb } = ctx;
  const R = [];
  const posName = POS_NAMES[myPos] || myPos;
  R.push(`你的手牌 ${key}，在 169 种起手牌里${rankText(top)}；你在${posName}${headsUp ? '（单挑）' : ''}。`);
  if (pre.level === 0) {
    const chart = openChart(myPos, headsUp, style.shift);
    const inChart = CHART_W[chart][KEY_INDEX[key]] > 0;
    const limpers = pre.limpers.length;
    if (myPos === 'BB' && la.canCheck) {
      if (top <= (limpers ? 0.08 : 0.15) && la.canRaise) {
        R.push(`没人加注，你的牌够强，可以在大盲位加注把底池做大。`);
        return { action: sizeTo(ctx, bb * (3 + limpers)), R, kind: 'bbRaise' };
      }
      R.push('没人加注，大盲可以免费看翻牌：过牌。');
      return { action: { type: 'check' }, R, kind: 'check' };
    }
    if (style.limper && !advice && inChart && top > 0.08 && la.canCall && roll() < 0.85) {
      return { action: { type: 'call' }, R, kind: 'limp' }; // 跟注站：能平跟就不加注
    }
    if (inChart && la.canRaise) {
      if (ctx.stackBB <= 12) {
        R.push(`你只剩约 ${Math.round(ctx.stackBB)} 个大盲，筹码短时"全下或弃牌"最简单有效。`);
        return { action: { type: 'raise', amount: la.maxTo }, R, kind: 'shove' };
      }
      const size = (myPos === 'SB' ? 3 : 2.5) * bb + limpers * bb;
      R.push(`这手牌在${posName}的开池范围内（该范围约占全部牌的 ${pct(rangePercent(CHART_W[chart]))}），前面没人加注，主动加注开池。`);
      if (limpers) R.push(`前面有 ${limpers} 人平跟，每多一个人多加 1 个大盲。`);
      return { action: sizeTo(ctx, size), R, kind: 'open' };
    }
    if (style.limper && top <= 0.6 && la.canCall && !advice && roll() < 0.8) {
      return { action: { type: 'call' }, R, kind: 'limp' };
    }
    R.push(`这手牌不在${posName}的开池范围里。位置越靠前、后面没说话的人越多，越要只玩强牌。`);
    return { action: la.canCheck ? { type: 'check' } : { type: 'fold' }, R, kind: 'foldPre' };
  }

  // 面对加注
  const eq = ctx.equity ?? 0;
  const raiser = ctx.models.find((m) => m.seat === pre.lastRaiser);
  if (raiser) R.push(`${raiser.name}：${raiser.desc}。`);
  const callers = ctx.models.filter((m) => m.voluntary && m.seat !== pre.lastRaiser);
  if (callers.length) R.push(`另外还有 ${callers.length} 人已经跟进。`);
  R.push(`你对这些人可能的牌，胜率约 ${pct(eq)}。`);
  const rq = requiredEquity(ctx, style);
  const need = rq.need;
  if (rq.allIn) R.push(`跟注要 ${la.callAmount}，底池 ${ctx.pot}：跟注后不会再有下注，胜率能全部兑现，按底池赔率需要 ${pct(need)} 胜率。`);
  else R.push(`跟注要 ${la.callAmount}，底池 ${ctx.pot}：按底池赔率要 ${pct(ctx.potOdds)} 胜率，考虑到${ctx.inPosition ? '你翻后有位置优势' : '你翻后没有位置（先行动）'}${rq.bigHand ? '、这手牌一旦成牌可能赢大底池' : ''}，实际需要约 ${pct(need)}。`);

  if (pre.level === 1) {
    const t3 = 0.56 + (1 - style.aggr) * 0.12;
    const wheelAce = /^A[2-5]s$/.test(key);
    const late = ['CO', 'BTN', 'SB'].includes(ctx.pos[pre.lastRaiser]);
    if (la.canRaise && (eq >= t3 || (!advice && wheelAce && late && roll() < style.bluff * 2))) {
      const openTo = ctx.view.currentBet;
      const mult = ctx.inPosition ? 3 : 4;
      const to = openTo * mult + callers.length * openTo;
      R.push(eq >= t3 ? `胜率明显占优，再加注（3-bet）为价值。` : `用同花小 A 偶尔再加注，有阻断 AA/AK 的作用。`);
      const kind = eq >= t3 ? '3bet' : '3betBluff';
      if (to >= ctx.effStack * 0.4) return { action: { type: 'raise', amount: la.maxTo }, R, kind };
      return { action: sizeTo(ctx, to), R, kind };
    }
  } else {
    const t4 = 0.6 + (1 - style.aggr) * 0.08;
    if (la.canRaise && eq >= t4) {
      const to = ctx.view.currentBet * 2.3;
      R.push('对方再加注的范围很窄，但你的牌仍然领先，继续加注。');
      if (to >= ctx.effStack * 0.35) return { action: { type: 'raise', amount: la.maxTo }, R, kind: '4bet' };
      return { action: sizeTo(ctx, to), R, kind: '4bet' };
    }
  }
  if (eq >= need) {
    R.push('胜率够，跟注。');
    return { action: { type: 'call' }, R, kind: 'call' };
  }
  R.push('胜率不够，弃牌是正确的止损。');
  return { action: { type: 'fold' }, R, kind: 'fold' };
}

// ---------- 翻牌后 ----------
function postflop(ctx, style, roll, advice) {
  const { la, pot, stage } = ctx;
  const R = [];
  const n = ctx.models.length;
  const eq = ctx.equity ?? 0;
  const strength = eq * (n + 1);
  const d = ctx.draws || {};
  const drawText = [d.flush && '同花听牌（约 9 张补牌）', d.straight && '两头顺子听牌（约 8 张补牌）', d.gutshot && '卡顺听牌（4 张补牌）'].filter(Boolean);
  R.push(`你现在的牌：${ctx.made}${drawText.length ? '，另有' + drawText.join('、') : ''}。`);
  for (const m of ctx.models) R.push(`${m.name}：${m.desc}。`);
  R.push(`对 ${n} 名对手的综合胜率约 ${pct(eq)}（平均份额是 ${pct(1 / (n + 1))}）。`);
  const lastAggrMe = ctx.pre.lastRaiser === ctx.me.seat; // 翻前最后一个加注的人是你
  const hasDraw = (d.flush || d.straight) && stage !== 'river';

  if (la.canCheck) {
    const vb = 1.25 + (1 - style.aggr) * 0.15;
    if (la.canRaise && strength >= vb) {
      const frac = strength > 1.6 ? 0.75 : 0.6;
      R.push(`你领先的可能性大，下注约 ${Math.round(frac * 100)}% 底池拿价值，也让听牌付出代价。`);
      return { action: sizeTo(ctx, pot * (frac + (style.aggr - 0.65) * 0.2)), R, kind: 'value' };
    }
    if (la.canRaise && hasDraw && n <= 2 && (advice ? true : roll() < style.aggr * 0.6)) {
      R.push('听牌可以"半诈唬"下注：对手弃牌你直接赢，被跟注还有机会补中。');
      return { action: sizeTo(ctx, pot * 0.55), R, kind: 'semibluff' };
    }
    if (la.canRaise && lastAggrMe && stage === 'flop' && n === 1 && (advice ? ctx.level >= 1 || eq > 0.4 : roll() < 0.35 + style.aggr * 0.3)) {
      R.push('你是翻前加注者，单挑时在翻牌小注"持续下注"能经常让对手弃牌。');
      return { action: sizeTo(ctx, pot * 0.4), R, kind: 'cbet' };
    }
    if (la.canRaise && !advice && n === 1 && stage !== 'flop' && roll() < style.bluff) {
      return { action: sizeTo(ctx, pot * 0.6), R, kind: 'bluff' };
    }
    R.push('牌力一般，过牌控制底池，免费看下一张或摊牌。');
    return { action: { type: 'check' }, R, kind: 'check' };
  }

  const { implied, need } = requiredEquity(ctx, style);
  R.push(`跟注要 ${la.callAmount}，跟注后底池 ${pot + la.callAmount}：按底池赔率要 ${pct(ctx.potOdds)} 胜率${implied ? '（听牌有隐含赔率，可以略放宽）' : ''}。`);
  const vr = 1.5 + (1 - style.aggr) * 0.2;
  if (la.canRaise && strength >= vr && (advice || roll() < 0.5 + style.aggr * 0.5)) {
    R.push('你的牌很强，加注拿更多价值。');
    return { action: sizeTo(ctx, ctx.view.currentBet + (pot + la.toCall) * 0.8), R, kind: 'raiseValue' };
  }
  if (eq >= need) {
    R.push(`胜率 ${pct(eq)} ≥ 需要的 ${pct(need)}，跟注长期是赚的。`);
    return { action: { type: 'call' }, R, kind: 'call' };
  }
  if (la.canRaise && hasDraw && !advice && roll() < style.aggr * style.bluff * 2) {
    return { action: sizeTo(ctx, ctx.view.currentBet + (pot + la.toCall) * 0.75), R, kind: 'bluffRaise' };
  }
  R.push(`胜率 ${pct(eq)} 低于需要的 ${pct(need)}，弃牌。`);
  return { action: { type: 'fold' }, R, kind: 'fold' };
}

// 按这个人的习惯改下注大小、偶尔慢打（见 persona.js）。只用于机器人，助手不用。
// 人下注常用整数：200 以下按 10，1000 以下按 25，再大按 50
function roundHuman(x, bb) {
  const unit = x < 10 * bb ? Math.max(1, Math.round(bb / 2)) : x < 50 * bb ? Math.round(bb * 1.25) : Math.round(bb * 2.5);
  return Math.round(x / unit) * unit;
}
function humanize(r, ctx, habit, rng) {
  const { la, pot, bb } = ctx;
  const noise = () => 0.88 + rng() * 0.24; // ±12%
  const sized = (to) => sizeTo(ctx, roundHuman(to, bb), false);
  if (r.kind === 'open') {
    const big = habit.bigOpen && ctx.top <= 0.04; // 拿到 AA、KK 这类牌时开得更大
    const mult = Math.max(habit.open, ctx.myPos === 'SB' ? 3 : 0) * (big ? 1.5 : 1);
    const R = r.R.concat(big ? '拿到顶级起手牌，开得比平时大。' : []);
    return { ...r, R, action: sized((mult + ctx.pre.limpers.length) * bb) };
  }
  if (ctx.stage === 'preflop' || r.action.type !== 'raise') return r;
  const strength = (ctx.equity ?? 0) * (ctx.models.length + 1);
  if (r.kind === 'value') {
    if (ctx.stage !== 'river' && strength >= 1.7 && ctx.models.length <= 2 && rng() < habit.trap) {
      return { ...r, kind: 'trap', action: { type: 'check' }, R: r.R.slice(0, -1).concat('牌很强，故意过牌慢打，等对手下注再加注。') };
    }
    const action = sized(pot * habit.bet * (strength > 1.6 ? 1.2 : 1) * noise());
    return { ...r, action, R: r.R.slice(0, -1).concat(`你领先的可能性大，下注约 ${Math.round((action.amount / pot) * 100)}% 底池拿价值。`) };
  }
  if (r.kind === 'cbet') return { ...r, action: sized(pot * Math.min(habit.bet, 0.5) * noise()) };
  if (r.kind === 'semibluff' || r.kind === 'bluff') return { ...r, action: sized(pot * habit.bet * noise()) };
  if (r.kind === 'raiseValue' || r.kind === 'bluffRaise') return { ...r, action: sized(ctx.view.currentBet + (pot + la.toCall) * 0.8 * noise()) };
  return r;
}

// 机器人决策：返回 { action, reasons, equity, label, kind, spot }。
// habit（persona.js 的 makeHabit）：给了就按这个人的习惯打（下注大小、偶尔慢打）；不给就是标准打法
export function decide(view, styleKey = 'pro', { rng = Math.random, trials = 700, habit = null } = {}) {
  const style = STYLES[styleKey] || STYLES.pro;
  const ctx = analyze(view, { trials, rng });
  if (!ctx) return null;
  let r = ctx.stage === 'preflop' ? preflop(ctx, style, rng, false) : postflop(ctx, style, rng, false);
  if (habit) r = humanize(r, ctx, habit, rng);
  const { la } = ctx;
  const invest = r.action.type === 'call' ? la.callAmount : r.action.type === 'raise' ? r.action.amount - ctx.me.bet : 0;
  const strong = ctx.stage === 'preflop' ? ctx.top <= 0.04 : (ctx.equity ?? 0) * (ctx.models.length + 1) >= 1.6;
  const spot = {
    stage: ctx.stage, bb: ctx.bb, invest, stack: ctx.me.chips, strong,
    facingRaise: ctx.stage === 'preflop' && ctx.pre.level >= 1 && !la.canCheck,
    need: la.canCheck ? null : requiredEquity(ctx, style).need,
  };
  return { action: r.action, reasons: r.R, equity: ctx.equity, label: actionLabel(r.action, la), kind: r.kind, spot };
}

// 助手建议：确定性的均衡型打法 + 完整理由
export function advise(view, { trials = 1600, rng = Math.random } = {}) {
  const ctx = analyze(view, { trials, rng });
  return ctx ? adviseCtx(ctx) : null;
}

// 已经有 analyze 的结果时直接给建议（复盘用，避免重算胜率）
export function adviseCtx(ctx) {
  const style = STYLES.pro;
  const r = ctx.stage === 'preflop' ? preflop(ctx, style, () => 1, true) : postflop(ctx, style, () => 1, true);
  return {
    action: r.action,
    kind: r.kind,
    label: actionLabel(r.action, ctx.la),
    reasons: r.R,
    equity: ctx.equity,
    potOdds: ctx.potOdds,
    position: POS_NAMES[ctx.myPos] || ctx.myPos,
    hand: ctx.made || ctx.key,
    holeText: ctx.hole.map(cardLabel).join(' '),
    opponents: ctx.models.map((m) => ({ name: m.name, desc: m.desc })),
  };
}

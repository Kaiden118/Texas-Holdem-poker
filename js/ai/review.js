// 牌局复盘：给你的每一步打分，指出更好的打法，估算差了多少。
// 思路参考多邻国国际象棋的"对局复盘"（Game Review）：挑出好棋、错过的机会和失误，失误可以"再试一次"。
// 打分用的是助手同一套估算（按对手动作推测范围 + 蒙特卡洛胜率 + 底池赔率），是近似值，不是求解器结论。
import { analyze, adviseCtx, requiredEquity, actionLabel, rankText } from './strategy.js';
import { openChart, CHART_W, KEY_INDEX, rangePercent, POS_NAMES } from './ranges.js';

// score 用来算"准确率"（所有步的平均分）
export const GRADES = {
  great: { name: '妙手', score: 100 },
  best: { name: '最佳', score: 100 },
  good: { name: '不错', score: 90 },
  missed: { name: '错过机会', score: 65 },
  inaccuracy: { name: '欠佳', score: 60 },
  mistake: { name: '失误', score: 30 },
  blunder: { name: '严重失误', score: 0 },
};
export const GRADE_ORDER = ['great', 'best', 'good', 'missed', 'inaccuracy', 'mistake', 'blunder'];
// 值得"再试一次"的等级
export const RETRY = new Set(['missed', 'inaccuracy', 'mistake', 'blunder']);
const SEVERITY = { blunder: 4, mistake: 3, missed: 2, inaccuracy: 1 };

// 胜率差在这个范围内算"接近"：对手范围是推测的，估算本身有几个百分点的误差
const CLOSE = 0.04;

const pct = (x) => Math.round(x * 100) + '%';
function bbs(chips, bb) {
  const v = chips / bb;
  return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + ' 个大盲';
}

// ---------- 记录一步 ----------
// 在你行动前调用（视图来自 viewFor(state, 你的座位)）。
// 返回 { spot, advice }：spot 是可序列化的复盘数据；advice 就是助手面板显示的建议，两者用同一次计算。
export function prepare(view, { trials = 1600, rng = Math.random } = {}) {
  const ctx = analyze(view, { trials, rng });
  if (!ctx) return null;
  const advice = adviseCtx(ctx);
  const rq = requiredEquity(ctx);
  const { la, me } = ctx;
  const C = la.callAmount;
  // 跟注后你能赢到的底池：短码跟注全下时，只算你够得着的那部分
  let eligible = 0;
  if (C > 0) {
    const myTotal = me.committed + C;
    for (const p of view.players) eligible += p.seat === me.seat ? myTotal : Math.min(p.committed, myTotal);
  }
  const breakEven = C > 0 ? C / eligible : 0;
  const pre = ctx.stage === 'preflop';
  const eq = ctx.equity;
  const need = C > 0 ? (pre ? breakEven / rq.realize : Math.max(0, breakEven - rq.implied)) : 0;
  advice.need = need;
  // 需要的胜率为什么和底池赔率不同（界面上解释用）
  advice.needWhy = C > 0 && C < la.toCall ? 'short' : pre ? (rq.allIn ? null : 'position') : rq.implied ? 'implied' : null;
  let chart = null;
  if (pre && ctx.pre.level === 0) {
    const name = openChart(ctx.myPos, ctx.headsUp, 0);
    chart = { name, inChart: CHART_W[name][KEY_INDEX[ctx.key]] > 0, width: rangePercent(CHART_W[name]) };
  }
  const n = ctx.models.length;
  const spot = {
    v: 1,
    stage: ctx.stage,
    hole: ctx.hole.slice(),
    board: ctx.board.slice(),
    key: ctx.key,
    top: ctx.top,
    pos: ctx.myPos,
    posName: POS_NAMES[ctx.myPos] || ctx.myPos,
    headsUp: ctx.headsUp,
    inPosition: ctx.inPosition,
    n,
    bb: ctx.bb,
    stackBB: ctx.stackBB,
    la: {
      pot: la.pot, toCall: la.toCall, callAmount: C, callIsAllIn: la.callIsAllIn, canCheck: la.canCheck,
      canCall: la.canCall, canRaise: la.canRaise, isBet: la.isBet, minTo: la.minTo, maxTo: la.maxTo,
      currentBet: la.currentBet, myBet: la.myBet, chips: la.chips,
    },
    eq,
    // 折算后的胜率：翻前乘上能兑现的比例，翻后听牌加上隐含赔率
    eqAdj: eq == null ? null : pre ? eq * rq.realize : eq + rq.implied,
    eligible,
    breakEven,
    need,
    realize: rq.realize,
    implied: rq.implied,
    hasDraw: rq.hasDraw,
    level: ctx.level ?? null,
    made: ctx.made ?? null,
    strength: eq == null ? null : eq * (n + 1),
    preLevel: ctx.pre.level,
    limpers: ctx.pre.limpers.length,
    chart,
    opps: ctx.models.map((m) => ({ name: m.name, desc: m.desc })),
    adv: { action: advice.action, kind: advice.kind, label: advice.label, reasons: advice.reasons },
  };
  return { spot, advice };
}

// ---------- 给一步打分 ----------
function normAction(spot, action) {
  const la = spot.la;
  const t = String(action && action.type || '');
  if (t === 'fold' || t === 'check') return la.canCheck ? { type: 'check' } : { type: 'fold' };
  if (t === 'call') return la.canCheck ? { type: 'check' } : { type: 'call' };
  if (t === 'raise' && la.canRaise) {
    let to = Math.round(Number(action.amount));
    if (!Number.isFinite(to)) to = la.minTo;
    return { type: 'raise', amount: Math.max(la.minTo, Math.min(la.maxTo, to)) };
  }
  return la.canCheck ? { type: 'check' } : { type: 'call' };
}

// 加注大小是否接近：比较"在当前下注额之上多加了多少"
function sizeNote(spot, a) {
  const adv = spot.adv.action;
  const la = spot.la;
  if (a.amount === la.maxTo && adv.amount === la.maxTo) return null;
  const mine = a.amount - la.currentBet;
  const theirs = adv.amount - la.currentBet;
  if (theirs <= 0) return null;
  const r = mine / theirs;
  if (r >= 0.6 && r <= 1.6) return null;
  return r > 1.6
    ? `你的${la.isBet ? '下注' : '加注'}比助手大不少（助手：${spot.adv.label}）。加太大时，比你差的牌都会弃掉，只有更好的牌跟你。`
    : `你的${la.isBet ? '下注' : '加注'}比助手小不少（助手：${spot.adv.label}）。加太小会给对手便宜的价格继续，听牌也能轻松跟。`;
}

// 方向和助手一致（都是下注/加注）时，按大小差多少给分
function sized(s, a, titleOk, P) {
  const note = sizeNote(s, a);
  if (!note) return { grade: 'best', title: titleOk, points: P };
  const la = s.la;
  const r = (a.amount - la.currentBet) / (s.adv.action.amount - la.currentBet);
  const word = la.isBet ? '下注' : '加注';
  // 牌力不算顶尖却下得远超底池，或者翻前加得特别大：只有更强的牌会继续（短码全下除外）
  const shortJam = a.amount === la.maxTo && s.stackBB <= 25;
  const tooBig = r > 1.6 && !shortJam && (s.stage === 'preflop' ? r > 2.5 : s.strength < 1.5 && a.amount - la.currentBet > la.pot);
  return { grade: tooBig ? 'inaccuracy' : 'good', title: tooBig ? `方向对，但${word}太大` : `方向对，${word}大小可以调整`, points: [...P, note] };
}

function byLoss(lossBB, close) {
  if (lossBB <= 0.3) return 'good';
  if (close) return lossBB <= 2 ? 'good' : 'inaccuracy';
  if (lossBB <= 2) return 'inaccuracy';
  if (lossBB <= 6) return 'mistake';
  return 'blunder';
}
const worse = (g1, g2) => (GRADE_ORDER.indexOf(g1) >= GRADE_ORDER.indexOf(g2) ? g1 : g2);

// 返回 { grade, name, score, label, title, points[], lossBB, better, betterLabel }
export function grade(spot, action) {
  const a = normAction(spot, action);
  let r;
  if (spot.stage === 'preflop' && spot.preLevel === 0) r = unopened(spot, a);
  else if (spot.la.canCheck) r = noBet(spot, a);
  else r = facingBet(spot, a);
  const adv = spot.adv.action;
  const same = a.type === adv.type && (a.type !== 'raise' || !sizeNote(spot, a));
  const better = same || r.grade === 'great' || r.grade === 'best' ? null : r.better || adv;
  return {
    grade: r.grade,
    name: GRADES[r.grade].name,
    score: GRADES[r.grade].score,
    label: actionLabel(a, spot.la),
    title: r.title,
    points: r.points.filter(Boolean),
    lossBB: r.lossBB ?? null,
    better,
    betterLabel: better ? actionLabel(better, spot.la) : null,
  };
}

// 翻牌前、前面没人加注（可以开池、平跟、弃牌；大盲可以过牌）
function unopened(s, a) {
  const adv = s.adv.action;
  const ch = s.chart;
  const P = [`你的手牌 ${s.key}，在 169 种起手牌里${rankText(s.top)}；你在${s.posName}${s.headsUp ? '（单挑）' : ''}。`];
  if (s.la.canCheck) {
    // 大盲，前面只有平跟
    if (a.type === 'check') {
      if (adv.type === 'check') return { grade: 'best', title: '过牌，免费看翻牌', points: P };
      return { grade: 'missed', title: '错过了在大盲加注的机会', points: [...P, '这手牌在大盲属于强牌：别人只是平跟，加注能把底池做大，也能拿到主动权。'] };
    }
    if (adv.type === 'raise') return sized(s, a, '强牌加注，做大底池', P);
    if (s.top <= 0.25) return { grade: 'good', title: '加注也可以', points: [...P, '牌力不错，加注没问题；不过在大盲没有位置，过牌看翻牌也很好。'] };
    return { grade: 'inaccuracy', title: '牌一般，过牌更好', points: [...P, '在大盲可以免费看翻牌。拿一般的牌加注，翻后还没有位置，容易被动。'] };
  }
  const width = ch ? ch.width : 0;
  P.push(`${s.posName}常用的开池范围约占全部牌的 ${pct(width)}，这手牌${ch && ch.inChart ? '在' : '不在'}范围内。`);
  if (adv.type === 'raise') {
    if (a.type === 'raise') {
      if (a.amount === s.la.maxTo && s.stackBB > 25 && s.adv.kind !== 'shove')
        return { grade: 'inaccuracy', title: '全下开池风险太大', points: [...P, `筹码还有约 ${Math.round(s.stackBB)} 个大盲时，全下只会让比你差的牌弃掉、更好的牌跟你。标准加注 2.5 到 3 个大盲就够了。`] };
      return sized(s, a, '主动加注开池', P);
    }
    if (a.type === 'call')
      return { grade: 'inaccuracy', title: '平跟不如加注', points: [...P, '加注开池可能直接赢下盲注，翻后也有主动权；平跟让后面的人便宜入池，你也失去了主动。'] };
    // 弃牌
    if (s.top <= 0.05) return { grade: 'blunder', title: '弃掉了顶级起手牌', points: [...P, '这是排在前 5% 的牌，在任何位置都应该加注入池。'] };
    if (s.top <= 0.12) return { grade: 'mistake', title: '弃掉了一手强牌', points: [...P, '这手牌排在前 12% 以内，应该加注开池。'] };
    if (s.top >= width * 0.8) return { grade: 'good', title: '边缘牌，弃掉也可以', points: [...P, '这手在开池范围的边上，加注和弃牌差别不大。'] };
    return { grade: 'missed', title: '错过了开池的机会', points: [...P, '前面没人加注，这手牌在你的位置可以主动加注开池。'] };
  }
  // 助手建议弃牌
  if (a.type === 'fold') {
    if (s.top <= 0.25) return { grade: 'great', title: '忍住了，没玩这手看起来不错的牌', points: [...P, '这手牌看着还行，但在这个位置后面还有很多人没说话，弃掉是对的。'] };
    return { grade: 'best', title: '弃牌正确', points: P };
  }
  const over = s.top - width;
  if (a.type === 'call') {
    if (s.la.toCall <= s.bb / 2) {
      if (s.top <= 0.6) return { grade: 'good', title: '小盲补齐，便宜看翻牌', points: [...P, '小盲只差半个大盲，补齐看翻牌问题不大；不过翻后你会先行动，牌力一般时别投入太多。'] };
      return { grade: 'inaccuracy', title: '牌太弱，补齐也不划算', points: [...P, '小盲补齐虽然便宜，但这手牌太弱，翻后又没有位置，长期是亏的。'] };
    }
    return { grade: s.top > 0.7 ? 'mistake' : 'inaccuracy', title: '平跟入池不划算', points: [...P, '这手牌不在开池范围里。平跟一来会被后面的人加注挤出，二来翻后很难赢大底池。不玩就弃掉；要玩就加注。'] };
  }
  // 不在范围里却加注开池
  if (a.amount === s.la.maxTo && s.stackBB > 25)
    return { grade: 'mistake', title: '拿范围外的牌全下', points: [...P, `筹码还有约 ${Math.round(s.stackBB)} 个大盲，拿弱牌全下被跟注时通常落后很多。`] };
  if (over <= 0.08) return { grade: 'good', title: '比开池范围稍松，问题不大', points: [...P, '这手牌离开池范围不远，偶尔玩一玩没问题。'] };
  if (over <= 0.25) return { grade: 'inaccuracy', title: '开池偏松', points: [...P, '这手牌比你所在位置的开池范围弱不少，被后面的人再加注时很难继续。'] };
  return { grade: 'mistake', title: '拿弱牌加注开池', points: [...P, '这手牌远在开池范围之外。后面还有人没说话时，弱牌开池经常要面对更强的牌。'] };
}

// 面对下注或加注：弃牌 / 跟注 / 加注
function facingBet(s, a) {
  const adv = s.adv.action;
  if (s.eqAdj == null) {
    // 理论上不会出现（面对加注时总有对手范围）；万一没有胜率，就只和助手比
    const same = a.type === adv.type;
    return { grade: same ? 'best' : 'inaccuracy', title: same ? '和助手的打法一致' : '和助手的打法不同', points: s.adv.reasons.slice(0, 3) };
  }
  const C = s.la.callAmount;
  const ev = s.eqAdj * s.eligible - C; // 跟注相对弃牌的筹码期望（估算）
  const margin = s.eq - s.need;
  const close = Math.abs(margin) <= CLOSE;
  const pre = s.stage === 'preflop';
  const P = [];
  if (pre) P.push(`你的手牌 ${s.key}（在 169 种起手牌里${rankText(s.top)}），在${s.posName}。`);
  else P.push(`你的牌：${s.made}${s.hasDraw ? '，还有听牌' : ''}。`);
  P.push(`跟注 ${C} 去争 ${s.eligible} 的底池：你的胜率约 ${pct(s.eq)}，需要约 ${pct(s.need)}${pre && s.realize !== 1 ? '（翻前按位置折算了翻后能兑现的胜率）' : s.implied ? '（已算上听牌的隐含赔率）' : ''}。`);
  const evText = ev >= 0 ? `按估算，跟注平均每次能多赢约 ${bbs(ev, s.bb)}。` : `按估算，跟注平均每次会亏约 ${bbs(-ev, s.bb)}。`;

  if (a.type === 'fold') {
    if (adv.type === 'fold') {
      const good = pre ? s.top <= 0.12 : s.level >= 2;
      if (good) return { grade: 'great', title: '放下了一手好牌', points: [...P, evText, '牌不错但胜率不够，能放下来很难得。'] };
      return { grade: 'best', title: '弃牌正确', points: [...P, evText] };
    }
    const lossBB = Math.max(0, ev) / s.bb;
    let g = byLoss(lossBB, close);
    if (pre && s.top <= 0.03) g = worse(g, 'blunder');
    else if (pre && s.top <= 0.08) g = worse(g, 'mistake');
    if (!pre && s.level >= 3 && s.eq >= 0.6) g = worse(g, 'mistake');
    const why = adv.type === 'raise' ? '助手建议加注：你的牌够强，加注能拿到更多价值。' : '胜率够，跟注长期是赚的。';
    return { grade: g, title: g === 'good' ? '弃牌也说得过去' : '不该弃牌', points: [...P, evText, why], lossBB };
  }

  if (a.type === 'call') {
    if (adv.type === 'call') {
      if (close && margin >= 0 && s.la.pot >= 10 * s.bb) return { grade: 'great', title: '边缘局面算对了', points: [...P, evText, '胜率刚好够，这种局面最考验计算。'] };
      if (!pre && s.level <= 1 && !s.hasDraw && margin >= 0) return { grade: 'great', title: '敢用小牌跟注', points: [...P, evText, '牌力不大，但对手的下注里诈唬和更差的牌够多，跟注是对的。'] };
      return { grade: 'best', title: '跟注正确', points: [...P, evText] };
    }
    if (adv.type === 'fold') {
      const lossBB = Math.max(0, -ev) / s.bb;
      const g = byLoss(lossBB, close);
      const extra = s.hasDraw ? '听牌补中的机会不够大，覆盖不了这次跟注。' : '胜率不够时，跟注越多亏得越多。';
      return { grade: g, title: g === 'good' ? '跟注也说得过去' : '跟注不划算', points: [...P, evText, extra], lossBB };
    }
    // 助手建议加注
    const big = (s.adv.kind === 'raiseValue' && (s.stage === 'river' || s.strength >= 2)) || (pre && s.top <= 0.03);
    if (big) return { grade: 'missed', title: '错过了加注拿价值的机会', points: [...P, '你的牌很强，加注能从比你差的牌那里多赢筹码；只跟注就少赚了。'] };
    return { grade: 'good', title: '跟注不错，加注更好', points: [...P, evText, '你的牌够强，加注能多拿价值。'] };
  }

  // 加注
  if (adv.type === 'raise') return sized(s, a, '加注正确', P);
  const add = a.amount - s.la.myBet;
  const fstar = add / (add + s.la.pot);
  const allIn = a.amount === s.la.maxTo;
  if (adv.type === 'call') {
    if (s.strength >= 1.3 || s.eq >= 0.5) return { grade: 'good', title: '加注也可以', points: [...P, evText, '你的牌够强，加注拿价值也说得过去；助手选择跟注是为了控制底池。'] };
    if (s.hasDraw && s.n === 1) return { grade: 'good', title: '听牌半诈唬加注', points: [...P, '单挑时用听牌加注：对手弃牌你直接赢，被跟注还有机会补中。'] };
    return { grade: ev >= 0 ? 'inaccuracy' : 'mistake', title: '跟注就够了', points: [...P, evText, '你的牌有一定胜率但不算强。加注后，比你差的牌多半会弃，比你好的会继续，你反而更被动。'] };
  }
  // 助手建议弃牌：这是诈唬加注
  const P2 = [...P, `这个加注要投入 ${add}，对手至少要在 ${pct(fstar)} 的情况下弃牌，你才不亏（假设被跟注就输）。`];
  if (allIn && s.n >= 2 && s.eq < 0.3) return { grade: 'blunder', title: '多人底池里诈唬全下', points: [...P2, `面对 ${s.n} 个对手，至少有一个人拿着能跟注的牌的可能性很大。`] };
  if (s.n === 1 && (s.hasDraw || fstar <= 0.45)) return { grade: 'inaccuracy', title: '诈唬加注，有风险', points: [...P2, s.hasDraw ? '好在你还有听牌，被跟注也有机会。' : '对手只有一个，偶尔诈唬可以，但别太频繁。'] };
  return { grade: 'mistake', title: '胜率不够，诈唬加注也不划算', points: [...P2, s.n >= 2 ? '多人底池里诈唬很难成功。' : '对手已经表现出牌力，这时诈唬需要的弃牌率太高。'] };
}

// 翻牌后、前面没人下注：过牌 / 下注
function noBet(s, a) {
  const adv = s.adv.action;
  const kind = s.adv.kind;
  const P = [`你的牌：${s.made}${s.hasDraw ? '，还有听牌' : ''}。对 ${s.n} 名对手的胜率约 ${pct(s.eq)}（平均份额是 ${pct(1 / (s.n + 1))}）。`];
  if (a.type === 'check') {
    if (adv.type === 'check') return { grade: 'best', title: '过牌正确', points: [...P, '牌力一般，过牌控制底池。'] };
    if (kind === 'value')
      return { grade: 'missed', title: '错过了下注拿价值的机会', points: [...P, s.stage === 'river' ? '你领先的可能性大。河牌过牌，比你差的牌就能免费摊牌，你少赢了一注。' : '你领先的可能性大。过牌让对手免费看牌：比你差的牌不用付钱，听牌也可能追上。'] };
    if (kind === 'semibluff') return { grade: 'good', title: '过牌可以，下注更主动', points: [...P, '你有听牌，下注"半诈唬"能让对手弃牌，被跟注还有机会补中。过牌免费看牌也不算错。'] };
    return { grade: 'good', title: '过牌可以，持续下注也不错', points: [...P, '你是翻前加注的人，单挑时在翻牌小注持续下注，常常能让对手弃牌。'] };
  }
  const B = a.amount;
  const fstar = B / (B + s.la.pot);
  if (adv.type === 'raise') return sized(s, a, '下注正确', P);
  if (s.strength >= 1) return { grade: 'good', title: '薄价值下注', points: [...P, '胜率在平均以上，下注拿一点价值说得过去；助手更倾向过牌控制底池。'] };
  if (s.hasDraw) return { grade: 'good', title: '听牌半诈唬', points: [...P, '用听牌下注：对手弃牌你直接赢，被跟注还有机会补中。'] };
  const P2 = [...P, `下注 ${B} 要让对手至少 ${pct(fstar)} 的情况下弃牌，才不亏（假设被跟注就输）。`];
  const allIn = B === s.la.maxTo;
  if (s.n >= 2) return { grade: allIn ? 'blunder' : 'mistake', title: '多人底池里诈唬', points: [...P2, '对手越多，有人拿着能跟注的牌的可能性越大。'] };
  if (allIn && B > 1.5 * s.la.pot) return { grade: 'mistake', title: '拿弱牌超额全下', points: [...P2, '全下的筹码远超底池，被跟注时几乎总是落后。'] };
  return { grade: 'inaccuracy', title: '诈唬下注', points: [...P2, '对手只有一个，偶尔诈唬可以，但别太频繁，尤其对爱跟注的人。'] };
}

// ---------- 汇总 ----------
// hands: [{ handNo, net, decisions: [{ spot, action, result }] }]
export function summarize(hands) {
  const all = [];
  hands.forEach((h, hi) => h.decisions.forEach((d, di) => all.push({ hi, di, handNo: h.handNo, r: d.result })));
  const counts = Object.fromEntries(GRADE_ORDER.map((g) => [g, 0]));
  let sum = 0;
  let lostBB = 0;
  for (const x of all) {
    counts[x.r.grade]++;
    sum += x.r.score;
    lostBB += x.r.lossBB || 0;
  }
  return {
    n: all.length,
    accuracy: all.length ? sum / all.length : null,
    counts,
    lostBB,
    moments: keyMoments(all),
    hands: hands.map((h) => ({ handNo: h.handNo, net: h.net, accuracy: handAccuracy(h), verdict: handVerdict(h) })),
  };
}

function handAccuracy(h) {
  return h.decisions.length ? h.decisions.reduce((a, d) => a + d.result.score, 0) / h.decisions.length : null;
}

// 关键时刻：最多 9 个（和多邻国一样），先保证 2 个妙手，再按严重程度放失误和错过的机会，最后按时间顺序排
export function keyMoments(all, max = 9) {
  const great = all.filter((x) => x.r.grade === 'great');
  const bad = all
    .filter((x) => SEVERITY[x.r.grade])
    .sort((a, b) => SEVERITY[b.r.grade] - SEVERITY[a.r.grade] || (b.r.lossBB || 0) - (a.r.lossBB || 0));
  const pick = great.slice(0, 2);
  for (const x of bad) if (pick.length < max) pick.push(x);
  for (const x of great.slice(2)) if (pick.length < max) pick.push(x);
  return pick.sort((a, b) => a.hi - b.hi || a.di - b.di);
}

// 结果和决策分开看：扑克短期有运气，打对了也可能输
export function handVerdict(h) {
  const gs = h.decisions.map((d) => d.result.grade);
  if (!gs.length) return null;
  const bad = gs.some((g) => g === 'mistake' || g === 'blunder');
  const clean = gs.every((g) => GRADES[g].score >= 90);
  if (h.net < 0 && clean) return '这手输了，但每一步都打得没问题：短期输赢有运气成分，长期看的是决策。';
  if (h.net > 0 && bad) return '赢了，但中间有失误：这次运气帮了你，同样的打法长期会亏。';
  if (h.net < 0 && bad) return '有失误，也输了筹码：看看标红的那一步。';
  return null;
}

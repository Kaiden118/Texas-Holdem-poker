// 让规则机器人更像真人：每人一套自己的习惯（出手快慢、开池多大、翻后爱下多大、会不会慢打），
// 开局时随机定下、一局里不变；思考时间按这一步难不难、押得大不大来定，而不是每步都一样。
// 助手的建议不用这些（它要给出稳定的标准打法）。

const HABITS = {
  // opens：开池加注到几个大盲（随机取一个）；bets：翻后有人过牌给你时常用的下注比例（占底池）
  // trap：拿到很强的牌时故意过牌慢打的概率；bigOpen：拿到顶级起手牌时开得更大的概率（常见的新手破绽）
  pro: { opens: [2.2, 2.5, 2.5, 3], bets: [0.33, 0.5, 0.66, 0.75], trap: 0.2, bigOpen: 0.1 },
  tag: { opens: [2.5, 3, 3], bets: [0.5, 0.66, 0.75], trap: 0.25, bigOpen: 0.1 },
  lag: { opens: [2, 2.5, 3, 3.5], bets: [0.5, 0.75, 1], trap: 0.1, bigOpen: 0.2 },
  station: { opens: [2, 3, 4], bets: [0.33, 0.5], trap: 0.35, bigOpen: 0.5 },
  rock: { opens: [3, 3.5, 4], bets: [0.5, 0.66], trap: 0.3, bigOpen: 0.4 },
};

export function makeHabit(style, rng = Math.random) {
  const h = HABITS[style] || HABITS.pro;
  const pick = (a) => a[Math.floor(rng() * a.length)];
  return {
    tempo: Math.round((0.7 + rng() * 0.7) * 100) / 100, // 0.7 是快手，1.4 是慢性子
    open: pick(h.opens),
    bet: pick(h.bets),
    trap: h.trap,
    bigOpen: rng() < h.bigOpen,
  };
}

// 想多久（毫秒）。d 是 strategy.decide 的结果（带 spot）。
// 烂牌秒扔；胜率离门槛越近、这一下押进去的筹码占剩余越多，想得越久；强牌有时秒下，有时故意想很久。
export function thinkMs(d, habit, rng = Math.random) {
  const s = d.spot || {};
  const a = d.action && d.action.type;
  let ms;
  const hopeless = s.need != null && d.equity != null && s.need - d.equity > 0.1; // 差得远，不用想
  if (a === 'fold' && ((s.stage === 'preflop' && !s.facingRaise) || hopeless)) ms = 450 + rng() * 350;
  else if (a === 'check' && !s.strong) ms = 600 + rng() * 600;
  else ms = 1000 + rng() * 900;
  if (s.need != null && d.equity != null) {
    const gap = Math.abs(d.equity - s.need);
    if (gap < 0.08) ms += ((0.08 - gap) / 0.08) * 2600; // 拿不准
  }
  if (s.stack > 0 && (a === 'call' || a === 'raise')) ms += Math.min(1, s.invest / s.stack) * 2400; // 押得大
  if (s.stage === 'river' && (a === 'call' || a === 'raise')) ms += 500;
  if (s.strong && a !== 'fold') ms = rng() < 0.5 ? ms * 0.55 : ms + 1500;
  ms *= ((habit && habit.tempo) || 1) * Math.exp((rng() - 0.5) * 0.6);
  return Math.round(Math.max(400, Math.min(7500, ms)));
}

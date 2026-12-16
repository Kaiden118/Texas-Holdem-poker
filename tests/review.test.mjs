import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, startHand, applyAction, advance, legalActions, viewFor } from '../js/engine/game.js';
import { mulberry32 } from '../js/engine/cards.js';
import { prepare, grade, summarize, keyMoments, handVerdict, GRADES } from '../js/ai/review.js';

const act = (g, type, amount) => applyAction(g, g.toAct, { type, amount });
const spotOf = (g, seed = 1) => prepare(viewFor(g, 0), { trials: 2500, rng: mulberry32(seed) });
function toStreet(g, stage) {
  while (g.stage !== stage) {
    if (g.roundOver) advance(g);
    else act(g, 'check');
  }
}

// 6 人桌，按钮在 3 号位：4 小盲、5 大盲、0 号（你）是枪口位，翻前第一个说话
function sixMax(hole) {
  const g = createGame({
    players: [{ name: '玩家', chips: 2000 }, ...[1, 2, 3, 4, 5].map((i) => ({ name: 'B' + i, chips: 2000, style: 'pro' }))],
    seed: 11,
  });
  startHand(g, { button: 3, rig: { holes: { 0: hole } } });
  assert.equal(g.toAct, 0);
  return g;
}

test('翻前开池：AA 弃牌是严重失误，标准加注是最佳，平跟欠佳', () => {
  const { spot, advice } = spotOf(sixMax(['As', 'Ad']));
  assert.equal(advice.action.type, 'raise');
  assert.equal(grade(spot, { type: 'fold' }).grade, 'blunder');
  assert.equal(grade(spot, advice.action).grade, 'best');
  assert.equal(grade(spot, advice.action).better, null);
  const limp = grade(spot, { type: 'call' });
  assert.equal(limp.grade, 'inaccuracy');
  assert.equal(limp.better.type, 'raise');
  assert.equal(grade(spot, { type: 'raise', amount: spot.la.maxTo }).grade, 'inaccuracy', '100 个大盲全下开池');
});

test('翻前开池：72o 弃牌最佳，加注开池是失误', () => {
  const { spot } = spotOf(sixMax(['7c', '2d']));
  assert.equal(grade(spot, { type: 'fold' }).grade, 'best');
  assert.equal(grade(spot, { type: 'raise', amount: 50 }).grade, 'mistake');
  assert.equal(grade(spot, { type: 'call' }).grade, 'mistake');
});

// 单挑：你是大盲（0 号），对手在按钮/小盲
function headsUp(hole, board) {
  const g = createGame({ players: [{ name: '玩家', chips: 2000 }, { name: '对手', chips: 2000, style: 'pro' }], seed: 5 });
  startHand(g, { button: 1, rig: { holes: { 0: hole }, board } });
  return g;
}

test('河牌面对大注：空气跟注是失误，弃牌正确', () => {
  const g = headsUp(['7c', '2d'], ['As', 'Kd', 'Qh', '9s', '4c']);
  act(g, 'raise', 60); // 对手加注到 60
  act(g, 'call'); // 你跟注
  toStreet(g, 'river');
  act(g, 'check');
  act(g, 'raise', 120); // 对手下注 120
  assert.equal(g.toAct, 0);
  const { spot } = spotOf(g);
  assert.equal(spot.la.callAmount, 120);
  assert.equal(spot.eligible, 360);
  assert.ok(spot.eq < 0.15, `空气的胜率应该很低：${spot.eq}`);
  const call = grade(spot, { type: 'call' });
  assert.ok(['mistake', 'blunder'].includes(call.grade), call.grade);
  assert.ok(call.lossBB > 2 && call.lossBB <= 6, String(call.lossBB));
  assert.equal(call.better.type, 'fold');
  assert.ok(call.points.some((p) => p.includes('会亏')));
  assert.ok(['best', 'great'].includes(grade(spot, { type: 'fold' }).grade));
});

test('河牌先行动拿着三条 A：过牌是错过机会，按建议下注是最佳', () => {
  const g = headsUp(['As', 'Ad'], ['Ac', 'Kd', '7h', '2s', '3c']);
  act(g, 'call'); // 对手平跟
  act(g, 'check');
  toStreet(g, 'river');
  assert.equal(g.toAct, 0);
  const { spot, advice } = spotOf(g);
  assert.equal(advice.kind, 'value');
  const chk = grade(spot, { type: 'check' });
  assert.equal(chk.grade, 'missed');
  assert.equal(chk.better.type, 'raise');
  assert.equal(grade(spot, advice.action).grade, 'best');
  // 40 的底池全下 1980：方向对但大小不对
  const jam = grade(spot, { type: 'raise', amount: spot.la.maxTo });
  assert.equal(jam.grade, 'good');
  assert.ok(jam.points.some((p) => p.includes('比助手大不少')));
});

test('复盘数据可以 JSON 往返，打分不变', () => {
  const g = headsUp(['Jh', 'Th'], ['9h', '8c', '2h', 'Kd', '3s']);
  act(g, 'raise', 60);
  assert.equal(g.toAct, 0);
  const { spot } = spotOf(g, 3);
  const copy = JSON.parse(JSON.stringify(spot));
  for (const a of [{ type: 'fold' }, { type: 'call' }, { type: 'raise', amount: 200 }]) assert.deepEqual(grade(copy, a), grade(spot, a));
  // 非法动作被修正：超出范围的加注压回到合法区间
  assert.equal(grade(spot, { type: 'raise', amount: 1e9 }).label.includes(String(spot.la.maxTo)), true);
});

test('汇总：准确率是平均分，关键时刻最多 9 个、按时间排序、失误优先', () => {
  const mk = (grade, lossBB = null) => ({ result: { grade, score: GRADES[grade].score, lossBB } });
  const hands = [
    { handNo: 1, net: -200, decisions: [mk('best'), mk('great'), mk('good')] },
    { handNo: 2, net: 300, decisions: [mk('blunder', 9), mk('best'), mk('missed')] },
    { handNo: 3, net: -100, decisions: [mk('mistake', 3), mk('inaccuracy', 1), mk('great'), mk('great'), mk('mistake', 4), mk('inaccuracy', 0.5), mk('missed'), mk('inaccuracy', 1.5)] },
  ];
  const s = summarize(hands);
  assert.equal(s.n, 14);
  const sum = hands.flatMap((h) => h.decisions).reduce((a, d) => a + d.result.score, 0);
  assert.equal(s.accuracy, sum / 14);
  assert.equal(s.counts.great, 3);
  assert.ok(s.moments.length <= 9);
  const grades = s.moments.map((m) => m.r.grade);
  assert.ok(grades.includes('blunder') && grades.filter((g) => g === 'mistake').length === 2);
  assert.ok(grades.filter((g) => g === 'great').length >= 2);
  for (let i = 1; i < s.moments.length; i++) {
    const [a, b] = [s.moments[i - 1], s.moments[i]];
    assert.ok(a.hi < b.hi || (a.hi === b.hi && a.di < b.di), '按时间顺序');
  }
  assert.equal(s.lostBB, 9 + 3 + 1 + 4 + 0.5 + 1.5);
  assert.equal(keyMoments([]).length, 0);
});

test('结果和决策分开看', () => {
  const mk = (grade) => ({ result: { grade, score: GRADES[grade].score } });
  assert.match(handVerdict({ net: -500, decisions: [mk('best'), mk('good')] }), /输了，但每一步/);
  assert.match(handVerdict({ net: 500, decisions: [mk('best'), mk('mistake')] }), /运气帮了你/);
  assert.equal(handVerdict({ net: 500, decisions: [mk('best')] }), null);
  assert.equal(handVerdict({ net: 0, decisions: [] }), null);
});

test('随机牌局自检：照助手建议打的每一步都评为最佳或妙手', async () => {
  const { decide } = await import('../js/ai/strategy.js');
  const { normalizeAction } = await import('../js/engine/game.js');
  const styles = ['tag', 'lag', 'station', 'rock', 'pro'];
  let n = 0;
  for (let s = 1; s <= 40; s++) {
    const g = createGame({ players: [{ name: '玩家' }, ...styles.slice(0, 1 + (s % 5)).map((st) => ({ style: st }))], seed: s });
    const rng = mulberry32(s);
    for (let hand = 0; hand < 3 && g.players[0].chips > 0 && g.players.filter((p) => p.chips > 0).length >= 2; hand++) {
      startHand(g);
      for (let guard = 0; g.stage !== 'complete' && guard < 100; guard++) {
        if (g.roundOver) { advance(g); continue; }
        const seat = g.toAct;
        if (seat === 0) {
          const { spot, advice } = prepare(viewFor(g, 0), { trials: 300, rng });
          const r = grade(spot, advice.action);
          assert.ok(['best', 'great'].includes(r.grade), `${advice.label} → ${r.grade}（${r.title}）`);
          // 打分结果总是完整的
          assert.ok(r.title && r.points.length && GRADES[r.grade]);
          n++;
          applyAction(g, 0, normalizeAction(g, rng() < 0.7 ? advice.action : { type: rng() < 0.5 ? 'call' : 'fold' }));
        } else {
          const d = decide(viewFor(g, seat), g.players[seat].style, { rng, trials: 200 });
          applyAction(g, seat, normalizeAction(g, d.action));
        }
      }
    }
  }
  assert.ok(n > 100, `决策步数太少：${n}`);
});

test('翻前面对全下：后面不会再下注，胜率不打折；普通加注才按位置打折', async () => {
  const { analyze, requiredEquity } = await import('../js/ai/strategy.js');
  const g = headsUp(['Ah', '7c']);
  act(g, 'raise', 2000); // 对手全下
  const ctx = analyze(viewFor(g, 0), { trials: 200, rng: mulberry32(1) });
  const rq = requiredEquity(ctx);
  assert.equal(rq.realize, 1);
  assert.equal(rq.need, ctx.potOdds);
  const { advice } = spotOf(g);
  assert.ok(advice.reasons.some((r) => r.includes('不会再有下注')));
  const g2 = headsUp(['Ah', '7c']);
  act(g2, 'raise', 60);
  const ctx2 = analyze(viewFor(g2, 0), { trials: 200, rng: mulberry32(1) });
  const rq2 = requiredEquity(ctx2);
  assert.ok(rq2.realize < 1);
  assert.ok(rq2.need > ctx2.potOdds, '没有位置时，需要的胜率高于底池赔率');
});

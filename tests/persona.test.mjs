import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, startHand, applyAction, advance, legalActions, viewFor, normalizeAction, totalPot } from '../js/engine/game.js';
import { mulberry32 } from '../js/engine/cards.js';
import { decide } from '../js/ai/strategy.js';
import { makeHabit, thinkMs } from '../js/ai/persona.js';

const STYLES = ['pro', 'tag', 'lag', 'station', 'rock'];

test('每种风格的习惯都在合理范围内', () => {
  const rng = mulberry32(7);
  for (const s of STYLES) {
    for (let i = 0; i < 50; i++) {
      const h = makeHabit(s, rng);
      assert.ok(h.tempo >= 0.7 && h.tempo <= 1.4, `tempo ${h.tempo}`);
      assert.ok(h.open >= 2 && h.open <= 4, `open ${h.open}`);
      assert.ok(h.bet > 0.3 && h.bet <= 1, `bet ${h.bet}`);
      assert.ok(h.trap >= 0 && h.trap < 0.5);
    }
  }
});

test('按习惯打：下注合法、理由里的比例和实际一致、慢打会说明，开池大小因人而异', () => {
  const rng = mulberry32(11);
  const opens = new Set();
  const kinds = {};
  for (let s = 1; s <= 30; s++) {
    const styles = STYLES.slice(0, 2 + (s % 4));
    const g = createGame({ players: styles.map((st) => ({ style: st })), seed: s });
    const habits = styles.map((st) => makeHabit(st, rng));
    for (let hand = 0; hand < 4 && g.players.filter((p) => p.chips > 0).length >= 2; hand++) {
      startHand(g);
      for (let guard = 0; g.stage !== 'complete' && guard < 100; guard++) {
        if (g.roundOver) { advance(g); continue; }
        const seat = g.toAct;
        const la = legalActions(g);
        const pot = totalPot(g);
        const d = decide(viewFor(g, seat), g.players[seat].style, { rng, trials: 150, habit: habits[seat] });
        kinds[d.kind] = (kinds[d.kind] || 0) + 1;
        if (d.action.type === 'raise') {
          assert.ok(d.action.amount >= la.minTo && d.action.amount <= la.maxTo, `${d.kind} ${d.action.amount} 不在 ${la.minTo}–${la.maxTo}`);
          if (d.kind === 'open') opens.add(d.action.amount / g.bb);
          if (d.kind === 'value') {
            const m = d.reasons.at(-1).match(/下注约 (\d+)% 底池/);
            assert.ok(m, d.reasons.at(-1));
            assert.equal(Number(m[1]), Math.round((d.action.amount / pot) * 100));
          }
        }
        if (d.kind === 'trap') {
          assert.equal(d.action.type, 'check');
          assert.match(d.reasons.at(-1), /慢打/);
        }
        assert.ok(d.spot && d.spot.stage === g.stage);
        applyAction(g, seat, normalizeAction(g, d.action));
      }
    }
  }
  assert.ok(opens.size >= 4, `开池大小只有 ${[...opens].join('、')} 个大盲`);
  assert.ok(kinds.value > 0 && kinds.open > 0, JSON.stringify(kinds));
});

test('不给习惯时就是原来的标准打法（助手和旧测试依赖这一点）', () => {
  const g = createGame({ players: [{ style: 'pro' }, { style: 'pro' }, { style: 'pro' }], seed: 3 });
  startHand(g, { button: 0 });
  const a = decide(viewFor(g, g.toAct), 'pro', { rng: mulberry32(5), trials: 200 });
  const b = decide(viewFor(g, g.toAct), 'pro', { rng: mulberry32(5), trials: 200 });
  assert.deepEqual(a.action, b.action);
  if (a.kind === 'open') assert.equal(a.action.amount, 50); // 标准开池 2.5 个大盲
});

test('思考时间：烂牌秒扔 < 拿不准 < 押上大半筹码；有上下限；慢性子更慢', () => {
  const habit = { tempo: 1 };
  const avg = (d, h = habit) => {
    const rng = mulberry32(1);
    let t = 0;
    for (let i = 0; i < 400; i++) t += thinkMs(d, h, rng);
    return t / 400;
  };
  const trash = avg({ action: { type: 'fold' }, spot: { stage: 'preflop', facingRaise: false } });
  const close = avg({ action: { type: 'call' }, equity: 0.3, spot: { stage: 'turn', need: 0.31, invest: 100, stack: 2000 } });
  const big = avg({ action: { type: 'call' }, equity: 0.6, spot: { stage: 'river', need: 0.3, invest: 1500, stack: 1600 } });
  assert.ok(trash < 1000, `烂牌 ${trash}`);
  assert.ok(close > trash * 2.5, `拿不准 ${close} vs 烂牌 ${trash}`);
  assert.ok(big > close, `押大 ${big} vs 拿不准 ${close}`);
  const slow = avg({ action: { type: 'call' }, equity: 0.3, spot: { stage: 'turn', need: 0.31, invest: 100, stack: 2000 } }, { tempo: 1.4 });
  assert.ok(slow > close * 1.3, `慢性子 ${slow} vs ${close}`);
  const rng = mulberry32(2);
  for (let i = 0; i < 300; i++) {
    const t = thinkMs({ action: { type: 'raise' }, equity: 0.9, spot: { stage: 'river', strong: true, need: 0.9, invest: 5000, stack: 5000 } }, { tempo: 1.4 }, rng);
    assert.ok(t >= 400 && t <= 7500, String(t));
  }
});

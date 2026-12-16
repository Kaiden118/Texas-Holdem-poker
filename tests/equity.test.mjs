import test from 'node:test';
import assert from 'node:assert/strict';
import { equityVsRanges, draws, strengthLevel } from '../js/ai/equity.js';
import { parseRange } from '../js/ai/ranges.js';
import { parseCards, mulberry32 } from '../js/engine/cards.js';

const eq = (hole, board, opponents, trials = 20000) =>
  equityVsRanges({ hole: parseCards(hole), board: board ? parseCards(board) : [], opponents, trials, rng: mulberry32(5) }).equity;

test('与公认数值对照：随机对手', () => {
  const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) < tol, `${msg}: ${a.toFixed(4)} vs ${b}`);
  near(eq('As Ah', '', [{}]), 0.852, 0.012, 'AA 对 1 个随机对手 ≈ 85.2%');
  near(eq('As Ah', '', [{}, {}, {}]), 0.64, 0.015, 'AA 对 3 个随机对手 ≈ 64%');
  near(eq('7c 2d', '', [{}]), 0.346, 0.012, '72o 对 1 个随机对手 ≈ 34.6%');
});

test('与公认数值对照：指定对手手牌', () => {
  const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) < tol, `${msg}: ${a.toFixed(4)} vs ${b}`);
  // AKo vs QQ 约 43%；AA vs KK 约 82%
  near(eq('As Kd', '', [{ weights: parseRange('QQ') }]), 0.43, 0.015, 'AKo vs QQ');
  near(eq('As Ah', '', [{ weights: parseRange('KK') }]), 0.82, 0.015, 'AA vs KK');
  // 翻牌后同花听牌 + 两张高牌 vs 顶对：约 45% 左右（9 张同花 + 6 张高牌补牌，扣掉部分）
  const fd = eq('Ah Qh', 'Kh 7h 2c', [{ weights: parseRange('KJo') }]);
  assert.ok(fd > 0.38 && fd < 0.52, 'AhQh vs KJo on Kh7h2c: ' + fd);
});

test('范围收紧时胜率下降', () => {
  const wide = eq('Kc Qd', '', [{ weights: parseRange('22+, A2s+, K2s+, A2o+, K2o+, Q2s+, Q2o+') }], 8000);
  const tight = eq('Kc Qd', '', [{ weights: parseRange('QQ+, AK') }], 8000);
  assert.ok(tight < wide - 0.15, `${tight} < ${wide}`);
});

test('听牌识别', () => {
  assert.deepEqual(draws(parseCards('Ah Qh'), parseCards('Kh 7h 2c')), { flush: true, straight: false, gutshot: false });
  assert.equal(draws(parseCards('9c 8d'), parseCards('7h 6s 2c')).straight, true);
  assert.equal(draws(parseCards('9c 8d'), parseCards('6h 5s 2c')).gutshot, true);
  assert.equal(strengthLevel(parseCards('Ks Qd'), parseCards('Kh 7h 2c')), 2, '顶对');
  assert.equal(strengthLevel(parseCards('7s 7d'), parseCards('Kh 7h 2c')), 3, '暗三条');
  assert.equal(strengthLevel(parseCards('4s 3d'), parseCards('Kh 9h 2c')), 0, '空气');
});

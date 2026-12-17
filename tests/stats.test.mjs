import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, startHand, applyAction, advance, legalActions } from '../js/engine/game.js';
import { handRecord, gameMeta, cleanHand, cleanGame, summarize } from '../js/stats/record.js';

const mk = (n, extra = {}) =>
  createGame({
    players: Array.from({ length: n }, (_, i) => ({ name: 'P' + i, chips: 1000, style: ['pro', 'lag', 'rock', 'station'][i % 4], secret: i === 2 })),
    sb: 10, bb: 20, seed: 7, ...extra,
  });
const act = (g, type, amount) => applyAction(g, g.toAct, { type, amount });
function runOut(g) {
  while (g.stage !== 'complete') {
    if (g.roundOver) advance(g);
    else act(g, legalActions(g).canCheck ? 'check' : 'call');
  }
}
const dec = (grade, score) => ({ result: { grade, score } });

test('翻前加注，其他人都弃牌：入池、加注都算，净赢 = 盲注', () => {
  const g = mk(4);
  startHand(g, { button: 3 }); // 0=小盲 1=大盲 2=枪口 3=庄位；翻前枪口、庄位先行动，都弃牌
  while (g.toAct !== 0) act(g, 'fold');
  act(g, 'raise', 60);
  while (g.stage !== 'complete') act(g, 'fold');
  const h = handRecord(g, { gameId: 'g1', decisions: [dec('best', 100)], t: 1000 });
  assert.equal(h.id, 'g1:1');
  assert.equal(h.pos, 'SB');
  assert.equal(h.vpip, true);
  assert.equal(h.pfr, true);
  assert.equal(h.flop, false);
  assert.equal(h.sd, false);
  assert.equal(h.net, 20, '收回自己的 60，加上大盲 20');
  assert.equal(h.dn, 1);
  assert.equal(h.ds, 100);
  assert.deepEqual(cleanHand(h), h, '校验不改动合法记录');
});

test('大盲没人加注，大家都弃牌：没有机会行动，入池率不计这手', () => {
  const g = mk(3);
  startHand(g, { button: 1 }); // 2=SB, 0=BB
  while (g.stage !== 'complete') act(g, 'fold');
  const h = handRecord(g, { gameId: 'g1', t: 1 });
  assert.equal(h.pos, 'BB');
  assert.equal(h.vpip, null);
  assert.equal(h.pfr, null);
  assert.equal(h.net, 10);
});

test('打到摊牌：记下摊牌输赢和对手风格，弃牌的对手不算', () => {
  const g = mk(3);
  startHand(g, {
    button: 0,
    rig: { holes: { 0: ['As', 'Ad'], 1: ['Kc', 'Kd'], 2: ['7c', '2d'] }, board: ['Ah', '9s', '4c', 'Jd', '3h'] },
  });
  // 0=BTN 先行动，跟注；1=SB 跟；2=BB 过 → 翻后 2 号弃牌
  act(g, 'call');
  act(g, 'call');
  act(g, 'check');
  advance(g);
  while (g.stage !== 'complete') {
    if (g.roundOver) { advance(g); continue; }
    if (g.toAct === 2) act(g, 'fold');
    else act(g, legalActions(g).canCheck ? 'check' : 'call');
  }
  const h = handRecord(g, { gameId: 'g2', t: 5 });
  assert.equal(h.flop, true);
  assert.equal(h.sd, true);
  assert.equal(h.sdWon, true);
  assert.equal(h.net, 40);
  assert.deepEqual(h.vs, [{ s: 'lag', x: 0 }]);
});

test('输掉的摊牌：净输 = 投入的全部', () => {
  const g = mk(2);
  startHand(g, { button: 0, rig: { holes: { 0: ['7c', '2d'], 1: ['As', 'Ad'] }, board: ['Ah', '9s', '4c', 'Jd', '3h'] } });
  runOut(g);
  const h = handRecord(g, { gameId: 'g3', t: 9 });
  assert.equal(h.sd, true);
  assert.equal(h.sdWon, false);
  assert.equal(h.net, -20);
  assert.equal(h.pos, 'BTN');
});

test('校验：丢掉不认识的字段，挡住坏数据', () => {
  const ok = { id: 'a:1', game: 'a', no: 1, t: 5, bb: 20, n: 3, pos: 'CO', net: -20, vpip: false, pfr: false, flop: false, sd: false, sdWon: true, vs: [{ s: 'lag', x: 0, evil: 1 }, { s: '<b>' }], dn: 1, ds: 60, bad: 0, extra: 'x' };
  const c = cleanHand(ok);
  assert.equal(c.extra, undefined);
  assert.equal(c.sdWon, false, '没摊牌就不可能摊牌赢');
  assert.deepEqual(c.vs, [{ s: 'lag', x: 0 }]);
  assert.equal(cleanHand({ ...ok, id: 'a b' }), null, 'id 里不能有空格');
  assert.equal(cleanHand({ ...ok, net: 1.5 }), null);
  assert.equal(cleanHand({ ...ok, ds: 500 }), null, '得分不能超过满分');
  assert.equal(cleanHand(null), null);
  const g = cleanGame({ id: 'a', t0: 10, t1: 5, bb: 20, result: 'draw', opps: [{ name: 'x'.repeat(99), style: 'lag', brain: 'srv:gpt' }] });
  assert.equal(g.result, null);
  assert.equal(g.t1, 10);
  assert.equal(g.opps[0].name.length, 24);
});

test('汇总：胜率、每百手、位置、随机座位揭晓前不露风格', () => {
  const H = (o) => ({ game: 'g', bb: 20, n: 3, pos: 'BTN', vpip: true, pfr: false, flop: true, sd: false, sdWon: false, vs: [], dn: 1, ds: 100, bad: 0, ...o });
  const hands = [
    H({ id: 'g:1', no: 1, t: 1, net: 100, sd: true, sdWon: true, vs: [{ s: 'rock', x: 1 }] }),
    H({ id: 'g:2', no: 2, t: 2, net: -20, pos: 'BB', vpip: false, flop: false, ds: 30, bad: 1 }),
    H({ id: 'g:3', no: 3, t: 3, net: 0, vpip: null, pfr: null, flop: false }),
    H({ id: 'g:4', no: 4, t: 4, net: -40, sd: true, vs: [{ s: 'lag', x: 0 }, { s: 'lag', x: 0 }] }),
  ];
  const games = [{ id: 'g', t0: 0, t1: 4, mode: 'play', bb: 20, chips: 1000, result: null, revealed: false, opps: [{ name: 'A', style: 'rock', secret: true, brain: 'rule' }] }];
  const s = summarize(games, hands);
  assert.equal(s.hands, 4);
  assert.equal(s.won, 1);
  assert.equal(s.lost, 2);
  assert.equal(s.winRate, 0.25);
  assert.equal(s.netBB, 2);
  assert.equal(s.bb100, 50);
  assert.equal(s.vpip, 2 / 3);
  assert.equal(s.vpipBase, 3);
  assert.equal(s.wtsd, 2 / 2);
  assert.equal(s.wsd, 0.5);
  assert.equal(s.accuracy, 330 / 4);
  assert.equal(s.mistakes, 1);
  assert.deepEqual(s.curve, [5, 4, 4, 2]);
  assert.equal(s.pos.BTN.n, 3);
  assert.equal(s.pos.BB.bb100, -100);
  assert.deepEqual(s.vs.random, { n: 1, win: 1, lose: 0, tie: 0 }, '没揭晓：算随机');
  assert.deepEqual(s.vs.lag, { n: 1, win: 0, lose: 1, tie: 0 }, '同一手两个激进型只算一次');
  assert.equal(s.games[0].opps[0].style, 'random');
  assert.equal(s.matches.played, 0);
  const s2 = summarize([{ ...games[0], result: 'win', revealed: true }], hands);
  assert.deepEqual(s2.vs.rock, { n: 1, win: 1, lose: 0, tie: 0 }, '揭晓后显示真实风格');
  assert.equal(s2.games[0].opps[0].style, 'rock');
  assert.deepEqual(s2.matches, { played: 1, won: 1, lost: 0 });
  assert.equal(summarize([], []).winRate, null);
});

test('一局的开局信息', () => {
  const g = mk(3);
  startHand(g, { button: 0 });
  const m = gameMeta(g, { id: 'x', t0: 5, t: 6 });
  assert.equal(m.revealed, false);
  assert.equal(m.chips, 1000);
  assert.deepEqual(m.opps.map((o) => o.style), ['lag', 'rock']);
  assert.deepEqual(cleanGame(m), m);
});

test('真实时间戳（毫秒）能通过校验', () => {
  const g = mk(2);
  startHand(g, { button: 0 });
  while (g.stage !== 'complete') act(g, 'fold');
  const now = Date.now();
  const h = handRecord(g, { gameId: 'g9', t: now });
  assert.equal(cleanHand(h)?.t, now);
  const m = gameMeta(g, { id: 'g9', t0: now - 1000, t: now });
  assert.equal(cleanGame(m)?.t1, now);
});

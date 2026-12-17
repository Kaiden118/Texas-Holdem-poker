import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, startHand, applyAction, advance, legalActions, viewFor, computePots, normalizeAction, totalPot,
} from '../js/engine/game.js';
import { mulberry32 } from '../js/engine/cards.js';

const mk = (stacks, extra = {}) =>
  createGame({ players: stacks.map((c, i) => ({ name: 'P' + i, chips: c })), sb: 10, bb: 20, seed: 7, ...extra });
const total = (g) => g.players.reduce((a, p) => a + p.chips + 0, 0);
const act = (g, type, amount) => applyAction(g, g.toAct, { type, amount });
function runOut(g) {
  while (g.stage !== 'complete') {
    if (g.roundOver) advance(g);
    else act(g, legalActions(g).canCheck ? 'check' : 'call');
  }
}

test('单挑：庄位是小盲，翻前先行动，翻后后行动', () => {
  const g = mk([1000, 1000]);
  startHand(g, { button: 0 });
  assert.equal(g.sbSeat, 0);
  assert.equal(g.bbSeat, 1);
  assert.equal(g.toAct, 0);
  assert.equal(g.players[0].bet, 10);
  assert.equal(g.players[1].bet, 20);
  act(g, 'call');
  assert.equal(g.toAct, 1, '大盲有选择权');
  const la = legalActions(g);
  assert.ok(la.canCheck && la.canRaise);
  act(g, 'check');
  assert.ok(g.roundOver);
  advance(g);
  assert.equal(g.stage, 'flop');
  assert.equal(g.board.length, 3);
  assert.equal(g.toAct, 1, '翻后大盲先行动');
});

test('三人桌：翻前庄位先行动，翻后小盲先行动', () => {
  const g = mk([1000, 1000, 1000]);
  startHand(g, { button: 0 });
  assert.equal(g.sbSeat, 1);
  assert.equal(g.bbSeat, 2);
  assert.equal(g.toAct, 0);
  act(g, 'call');
  act(g, 'call');
  act(g, 'check');
  advance(g);
  assert.equal(g.toAct, 1);
});

test('最小加注规则', () => {
  const g = mk([1000, 1000, 1000]);
  startHand(g, { button: 0 });
  let la = legalActions(g);
  assert.equal(la.minTo, 40);
  assert.throws(() => act(g, 'raise', 30));
  act(g, 'raise', 70); // 加了 50
  la = legalActions(g);
  assert.equal(la.minTo, 120, '再加注至少再加 50');
  assert.throws(() => act(g, 'raise', 100));
  act(g, 'raise', 120);
  assert.equal(g.currentBet, 120);
});

test('不足一次完整加注的全下，不重新开放加注', () => {
  // P0 下注 100，P1 全下 150（最小加注应到 200），P2 跟注，回到 P0 只能跟或弃
  const g = mk([1000, 150 + 20, 1000]);
  startHand(g, { button: 2 }); // P0 小盲，P1 大盲，P2 庄位
  act(g, 'call'); // P2 跟 20
  act(g, 'call'); // P0 补到 20
  act(g, 'check'); // P1
  advance(g);
  assert.equal(g.toAct, 0);
  act(g, 'raise', 100);
  act(g, 'raise', 150); // P1 全下
  assert.ok(g.players[1].allIn);
  let la = legalActions(g);
  assert.ok(la.canRaise, 'P2 还没行动过，可以加注');
  act(g, 'call');
  la = legalActions(g);
  assert.equal(g.toAct, 0);
  assert.equal(la.toCall, 50);
  assert.equal(la.canRaise, false, 'P0 已经行动过，不完整加注不重开');
});

test('边池：三种筹码量全下，最短的人牌最大', () => {
  const g = mk([100, 300, 600]);
  startHand(g, {
    button: 0,
    rig: {
      holes: { 0: ['As', 'Ah'], 1: ['Ks', 'Kh'], 2: ['Qs', 'Qh'] },
      board: ['2c', '7d', '9h', '3s', '4c'],
    },
  });
  // 翻前：P0 庄位先行动
  act(g, 'raise', 100); // P0 全下
  act(g, 'raise', 300); // P1 全下
  act(g, 'call'); // P2 跟 300
  runOut(g);
  assert.equal(g.stage, 'complete');
  const pots = g.results.pots;
  assert.deepEqual(pots.map((p) => p.amount), [300, 400]);
  assert.deepEqual(pots[0].winners, [0]);
  assert.deepEqual(pots[1].winners, [1]);
  assert.equal(g.players[0].chips, 300);
  assert.equal(g.players[1].chips, 400);
  assert.equal(g.players[2].chips, 300);
  assert.equal(total(g), 1000);
});

test('平分底池：公共牌是最大牌型', () => {
  const g = mk([1000, 1000, 1000], { sb: 5, bb: 10 });
  startHand(g, {
    button: 0,
    rig: {
      holes: { 0: ['2c', '3d'], 1: ['4c', '5d'], 2: ['6c', '7d'] },
      board: ['As', 'Ks', 'Qs', 'Js', 'Ts'],
    },
  });
  act(g, 'fold'); // P0 弃牌，底池 15 由 P1、P2 平分
  act(g, 'call');
  act(g, 'check');
  runOut(g);
  // P0 弃牌损失 0；P1 投入 10、P2 投入 10，底池 20，两人各 10
  assert.equal(g.players[1].chips, 1000);
  assert.equal(g.players[2].chips, 1000);
  assert.equal(total(g), 3000);
});

test('弃牌者投入的筹码计入底池', () => {
  const players = [
    { seat: 0, folded: true, out: false, committed: 5 },
    { seat: 1, folded: false, out: false, committed: 10 },
    { seat: 2, folded: false, out: false, committed: 10 },
  ];
  const pots = computePots(players);
  assert.deepEqual(pots, [{ amount: 25, eligible: [1, 2] }]);
});

test('零头分配：奇数底池，多出的 1 个筹码给庄位左手边第一个赢家', () => {
  const g = mk([1000, 1000, 1000], { sb: 5, bb: 10 });
  startHand(g, {
    button: 0,
    rig: {
      holes: { 0: ['2c', '3d'], 1: ['4c', '5d'], 2: ['6c', '7d'] },
      board: ['As', 'Ks', 'Qs', 'Js', 'Ts'],
    },
  });
  act(g, 'call'); // P0 庄位跟 10
  act(g, 'fold'); // P1 小盲弃牌，5 留在底池
  act(g, 'check'); // P2 大盲
  runOut(g);
  assert.equal(g.players[0].chips, 1002);
  assert.equal(g.players[2].chips, 1003);
  assert.equal(g.players[1].chips, 995);
});

test('所有人弃牌，大盲赢得盲注', () => {
  const g = mk([1000, 1000, 1000]);
  startHand(g, { button: 0 });
  act(g, 'fold');
  act(g, 'fold');
  assert.equal(g.stage, 'complete');
  assert.equal(g.results.showdown, false);
  assert.equal(g.players[2].chips, 1010);
  assert.equal(g.players[1].chips, 990);
});

test('视图隐藏别人的底牌和牌堆', () => {
  const g = mk([1000, 1000, 1000]);
  startHand(g, { button: 0 });
  const v = viewFor(g, 1);
  assert.equal(v.deck, undefined);
  assert.equal(v.seed, undefined);
  assert.deepEqual(v.players[0].hole, [null, null]);
  assert.equal(v.players[1].hole.length, 2);
  assert.notEqual(v.players[1].hole[0], null);
});

test('normalizeAction 修正非法意图', () => {
  const g = mk([1000, 1000, 1000]);
  startHand(g, { button: 0 });
  assert.deepEqual(normalizeAction(g, { type: 'check' }), { type: 'fold' });
  assert.deepEqual(normalizeAction(g, { type: 'raise', amount: 5 }), { type: 'raise', amount: 40 });
  assert.deepEqual(normalizeAction(g, { type: 'raise', amount: 99999 }), { type: 'raise', amount: 1000 });
  assert.deepEqual(normalizeAction(g, { type: 'allin' }), { type: 'raise', amount: 1000 });
  assert.deepEqual(normalizeAction(g, { type: 'dance' }), { type: 'fold' });
});

test('随机对局 3000 手：筹码守恒、不报错、每手都能结束', () => {
  const rng = mulberry32(99);
  for (let game = 0; game < 30; game++) {
    const N = 2 + (game % 5);
    const g = createGame({
      players: Array.from({ length: N }, (_, i) => ({ chips: 200 + Math.floor(rng() * 1800) })),
      sb: 10, bb: 20, seed: game,
    });
    const start = total(g);
    for (let h = 0; h < 100 && g.players.filter((p) => p.chips > 0).length >= 2; h++) {
      startHand(g);
      let guard = 0;
      while (g.stage !== 'complete') {
        assert.ok(guard++ < 500, '死循环');
        if (g.roundOver) { advance(g); continue; }
        const la = legalActions(g);
        const r = rng();
        if (la.canRaise && r < 0.25) {
          const to = la.minTo + Math.floor(rng() * (la.maxTo - la.minTo + 1));
          act(g, 'raise', to);
        } else if (r < 0.4 && la.canCall) act(g, 'fold');
        else act(g, la.canCheck ? 'check' : 'call');
        assert.equal(total(g) + totalPot(g) - (g.stage === 'complete' ? totalPot(g) : 0), start, '筹码守恒（进行中）');
      }
      assert.equal(total(g), start, '筹码守恒');
      for (const p of g.players) assert.ok(p.chips >= 0);
    }
  }
});

test('随机座位：风格只有自己看得到，揭晓后才公开；助手据此退回默认估计', async () => {
  const { advise } = await import('../js/ai/strategy.js');
  const g = createGame({ players: [{ name: '玩家', kind: 'human' }, { name: '甲', style: 'station', secret: true }, { name: '乙', style: 'rock' }], seed: 7 });
  startHand(g, { button: 1 }); // 保密座位在按钮位，先于真人行动
  const mine = viewFor(g, 0);
  assert.equal(mine.players[1].style, null, '真人看不到保密座位的风格');
  assert.equal(mine.players[2].style, 'rock', '公开座位照常可见');
  assert.equal(viewFor(g, 1).players[1].style, 'station', '机器人自己知道自己的风格');
  assert.equal(viewFor(g, 2).players[1].style, null, '其他机器人也看不到');
  assert.equal(g.players[1].style, 'station', '不改动真实状态');
  // 助手估范围：保密的跟注站按"未知风格"估（约前 53%），揭晓后才按跟注站估（更宽）
  assert.equal(g.toAct, 1);
  while (g.toAct !== 0) { const la = legalActions(g); applyAction(g, g.toAct, la.canCheck ? { type: 'check' } : { type: 'call' }); }
  const before = advise(viewFor(g, 0)).opponents.find((o) => o.name === '甲').desc;
  g.revealed = true;
  const after = advise(viewFor(g, 0)).opponents.find((o) => o.name === '甲').desc;
  assert.match(before, /约前 53%/);
  assert.notEqual(before, after, '风格一旦可见，估计就会变：说明隐藏确实起作用');
  assert.equal(viewFor(g, 0).players[1].style, 'station', '揭晓后可见');
});

test('摊牌说明：同一对比踢脚、平分、边池，没摊牌就不说明', async () => {
  const { showdownNotes, logLines } = await import('../js/ai/describe.js');
  // 都是一对 A，踢脚 K 对 Q
  let g = mk([1000, 1000]);
  startHand(g, { button: 0, rig: { holes: { 0: ['As', 'Kd'], 1: ['Ah', 'Qc'] }, board: ['Ac', '9d', '7h', '4s', '2c'] } });
  act(g, 'call');
  act(g, 'check');
  runOut(g);
  assert.deepEqual(showdownNotes(g), ['P0和P1都是「一对 A」，就比剩下的 3 张（踢脚）：P0 K、9、7，P1 Q、9、7。最大的一张 K 比 Q 大，所以P0赢。']);
  const lines = logLines(viewFor(g, 1));
  assert.equal(lines.at(-1).kind, 'why');
  assert.match(lines.at(-1).text, /所以P0赢/);

  // 公共牌是皇家同花顺：平分
  g = mk([1000, 1000, 1000], { sb: 5, bb: 10 });
  startHand(g, { button: 0, rig: { holes: { 0: ['2c', '3d'], 1: ['4c', '5d'], 2: ['6c', '7d'] }, board: ['As', 'Ks', 'Qs', 'Js', 'Ts'] } });
  act(g, 'fold');
  act(g, 'call');
  act(g, 'check');
  runOut(g);
  assert.deepEqual(showdownNotes(g), ['P1和P2都是「皇家同花顺」，各自最好的 5 张点数完全一样，花色不分大小，平分。']);

  // 三人全下：主池 AA 赢 KK，边池 KK 赢 QQ
  g = mk([100, 300, 600]);
  startHand(g, { button: 0, rig: { holes: { 0: ['As', 'Ah'], 1: ['Ks', 'Kh'], 2: ['Qs', 'Qh'] }, board: ['2c', '7d', '9h', '3s', '4c'] } });
  act(g, 'raise', 100);
  act(g, 'raise', 300);
  act(g, 'call');
  runOut(g);
  assert.deepEqual(showdownNotes(g, (s) => (s === 0 ? '你' : 'P' + s)), [
    '主池：你和P1都是一对，比对子：你 A，P1 K，A 比 K 大，所以你赢。',
    '边池 1：P1和P2都是一对，比对子：P1 K，P2 Q，K 比 Q 大，所以P1赢。',
  ]);

  // 你（P2）也在主池里但没赢：主池拿赢家和你比，而不是和第二名比
  assert.deepEqual(showdownNotes(g, (s) => (s === 2 ? '你' : 'P' + s), 2), [
    '主池：P0和你都是一对，比对子：P0 A，你 Q，A 比 Q 大，所以P0赢。',
    '边池 1：P1和你都是一对，比对子：P1 K，你 Q，K 比 Q 大，所以P1赢。',
  ]);
  // 牌局记录用看记录的人的视角
  assert.match(logLines(viewFor(g, 2)).filter((l) => l.kind === 'why')[0].text, /^主池：P0和P2都是一对/);

  // 其他人都弃牌：没有摊牌，没有说明
  g = mk([1000, 1000]);
  startHand(g, { button: 0 });
  act(g, 'fold');
  assert.equal(g.stage, 'complete');
  assert.deepEqual(showdownNotes(g), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine/game.js';
import { rotateView } from '../js/engine/rotate.js';
import { positions } from '../js/ai/ranges.js';
import { createLobby, cleanName, PACE } from '../server/online.mjs';
import { createServer } from '../server/server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await sleep(2);
  }
}
const err = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

// ---------- 视图旋转 ----------
function playedGame() {
  const g = E.createGame({ players: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, kind: 'bot', style: 'station' })), seed: 7 });
  E.startHand(g, { button: 3 });
  for (let i = 0; g.stage !== 'complete' && i < 200; i++) {
    if (g.roundOver) { E.advance(g); continue; }
    const la = E.legalActions(g);
    E.applyAction(g, g.toAct, la.canCheck ? { type: 'check' } : { type: 'call' });
  }
  return g;
}

test('rotateView：看的人坐 0 号位，位置、底池、输赢都对得上', () => {
  const g = playedGame();
  assert.equal(g.stage, 'complete');
  const N = g.players.length;
  const pos0 = positions(g);
  for (let k = 0; k < N; k++) {
    const v = rotateView(E.viewFor(g, k), k);
    assert.equal(v.viewer, 0);
    assert.equal(v.players[0].name, g.players[k].name);
    v.players.forEach((p, j) => {
      assert.equal(p.seat, j);
      assert.equal(p.name, g.players[(j + k) % N].name);
    });
    assert.equal(v.players[v.button].name, g.players[g.button].name);
    assert.equal(v.players[v.sbSeat].name, g.players[g.sbSeat].name);
    assert.equal(v.players[v.bbSeat].name, g.players[g.bbSeat].name);
    const pos = positions(v);
    v.players.forEach((p, j) => assert.equal(pos[j], pos0[(j + k) % N], '位置名不变'));
    for (const e of v.log) if ('seat' in e) assert.ok(e.seat >= 0 && e.seat < N);
    const names = (log) => log.filter((e) => 'seat' in e).map((e) => e.t + e.a + e.amount);
    assert.deepEqual(names(v.log), names(g.log));
    v.log.forEach((e, n) => { if ('seat' in e) assert.equal(v.players[e.seat].name, g.players[g.log[n].seat].name); });
    for (const [s, amt] of Object.entries(v.results.won)) assert.equal(g.results.won[(+s + k) % N], amt);
    v.results.pots.forEach((pot, n) => pot.winners.forEach((w, m) => assert.equal(v.players[w].name, g.players[g.results.pots[n].winners[m]].name)));
    assert.equal(E.totalPot(v), E.totalPot(g));
  }
});

test('rotateView：行动中的局面，合法动作和原来一样', () => {
  const g = E.createGame({ players: [1, 2, 3, 4].map((i) => ({ name: 'p' + i, kind: 'bot', style: 'tag' })), seed: 3 });
  E.startHand(g, { button: 0 });
  E.applyAction(g, g.toAct, { type: 'raise', amount: 60 });
  const k = g.toAct;
  const v = rotateView(E.viewFor(g, k), k);
  assert.equal(v.toAct, 0);
  const { seat: s1, ...a } = E.legalActions(g);
  const { seat: s2, ...b } = E.legalActions(v);
  assert.deepEqual(a, b);
  assert.equal(s2, 0);
  assert.equal(v.players[v.lastAggressor].name, g.players[g.lastAggressor].name);
});

test('昵称：去掉控制字符和方向字符，最多 12 个字', () => {
  assert.equal(cleanName('  小\u202e王\u0000 '), '小王');
  assert.equal(cleanName('一二三四五六七八九十甲乙丙'), '一二三四五六七八九十甲乙');
  assert.equal(cleanName(null), '');
});

// ---------- 房间 ----------
const FAST = 0.002; // 所有等待乘 0.002：30 秒限时 = 60 毫秒

function room(opts = {}) {
  const lobby = createLobby({ pace: FAST, ...opts });
  const host = lobby.create({ name: '房主', seats: ['friend', 'tag', 'random'], chips: 1000, turn: 30 });
  const friend = lobby.join({ code: host.code, name: '小王' });
  return { lobby, host, friend, R: lobby.room(host.code) };
}
const inPot = (g) => (g.stage === 'complete' || g.stage === 'idle' ? 0 : 1); // 一手结束后 committed 已经算进赢家的筹码
const total = (R) => R.game.players.reduce((a, p) => a + p.chips + inPot(R.game) * p.committed, 0) + R.seats.reduce((a, s) => a + (s.pending || 0), 0);
const buyins = (R) => R.seats.reduce((a, s) => a + (s.buyins || 0), 0);

test('开房、加入：座位、名字、筹码', () => {
  const { lobby, host, friend, R } = room();
  assert.match(host.code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(friend.seat, 1);
  assert.notEqual(friend.token, host.token);
  assert.deepEqual(R.seats.map((s) => s.kind), ['human', 'human', 'bot', 'bot']);
  assert.deepEqual(R.game.players.map((p) => p.chips), [1000, 1000, 1000, 1000]);
  // 同一个口令再加入：回到原座位，不占新座位
  assert.equal(lobby.join({ code: host.code, token: friend.token }).seat, 1);
  assert.equal(err(() => lobby.join({ code: host.code, name: '小李' })), 'full');
  assert.equal(err(() => lobby.join({ code: 'ZZZZZZ', name: 'x' })), 'no_room');
  assert.equal(err(() => lobby.start({ code: host.code, token: friend.token })), 'not_host');
  assert.equal(err(() => lobby.create({ name: 'x', seats: ['tag'] })), 'no_friend');
  lobby.stop();
});

test('每个人只看得到自己的底牌，看不到牌堆和种子；随机座位的风格保密', async () => {
  const { lobby, host, friend, R } = room();
  lobby.start({ code: host.code, token: host.token });
  await until(() => R.game.stage === 'preflop');
  const got = {};
  for (const [who, tk] of [['host', host.token], ['friend', friend.token]]) {
    await new Promise((r) => lobby.poll({ code: host.code, token: tk, ver: -1 }, (d) => { got[who] = d; r(); }));
  }
  for (const [who, d] of Object.entries(got)) {
    const v = d.game;
    assert.equal(v.viewer, 0);
    assert.equal(v.deck, undefined);
    assert.equal(v.seed, undefined);
    assert.equal(v.deckPos, undefined);
    assert.ok(v.players[0].hole.every((c) => c != null), who + ' 看得到自己的牌');
    for (const p of v.players.slice(1)) assert.ok(p.hole.every((c) => c === null), who + ' 看不到别人的牌');
    const secret = v.players.find((p) => p.secret);
    assert.equal(secret.style, null, '随机座位不公开风格');
    assert.equal(JSON.stringify(d).includes('token'), false, '口令不外发');
  }
  // 两个人看到的是同一张桌子：转回去后名字和筹码一致
  assert.equal(got.friend.game.players[3].name, '房主');
  assert.equal(got.host.game.players[1].name, '小王');
  assert.deepEqual(got.host.game.players[0].hole, R.game.players[0].hole);
  assert.deepEqual(got.friend.game.players[0].hole, R.game.players[1].hole);
  lobby.stop();
});

test('不合规的操作都被拒绝：没轮到、局面过时、金额不对、口令错', async () => {
  const { lobby, host, friend, R } = room();
  lobby.start({ code: host.code, token: host.token });
  await until(() => R.game.stage === 'preflop' && R.seats[R.game.toAct].kind === 'human' && !R.game.roundOver, 8000);
  const g = R.game;
  const i = g.toAct;
  const me = i === 0 ? host : friend;
  const other = i === 0 ? friend : host;
  const base = { code: host.code, token: me.token, hand: g.handNo, n: g.log.length };
  assert.equal(err(() => lobby.act({ ...base, token: other.token, action: { type: 'call' } })), 'not_your_turn');
  assert.equal(err(() => lobby.act({ ...base, n: base.n - 1, action: { type: 'call' } })), 'stale');
  assert.equal(err(() => lobby.act({ ...base, action: { type: 'raise', amount: 25 } })), 'illegal');
  assert.equal(err(() => lobby.act({ ...base, action: { type: 'raise', amount: 99999 } })), 'illegal');
  assert.equal(err(() => lobby.act({ ...base, action: { type: 'raise', amount: 60.5 } })), 'illegal');
  assert.equal(err(() => lobby.act({ ...base, action: { type: 'allin' } })), 'illegal');
  assert.equal(err(() => lobby.act({ ...base, token: 'x'.repeat(24), action: { type: 'call' } })), 'no_room', '口令不对和房间号不对是同一个回答');
  assert.equal(g.toAct, i, '被拒的操作不改变局面');
  const d = lobby.act({ ...base, action: { type: 'raise', amount: 60 } });
  assert.equal(d.game.log.at(-1).a, 'raise');
  assert.equal(d.game.log.at(-1).seat, 0, '返回的视图里自己是 0 号位');
  lobby.stop();
});

test('一直猜房间号会被限速，但已经坐下的人照常打', async () => {
  const { lobby, host, friend } = room();
  for (let i = 0; i < 20; i++) assert.equal(err(() => lobby.join({ code: 'AAAAA' + i, name: 'x' })), 'no_room');
  for (let i = 0; i < 10; i++) assert.equal(err(() => lobby.poll({ code: host.code, token: 'guess' + i, ver: 0 }, () => {})), 'no_room');
  assert.equal(err(() => lobby.join({ code: 'AAAAAA', name: 'x' })), 'slow_down');
  assert.equal(err(() => lobby.join({ code: host.code, name: 'x' })), 'slow_down', '限速时猜对了也不放行');
  assert.equal(err(() => lobby.poll({ code: host.code, token: 'guess', ver: 0 }, () => {})), 'slow_down');
  const d = await new Promise((r) => lobby.poll({ code: host.code, token: friend.token, ver: 0 }, r));
  assert.equal(d.seats[0].name, '小王', '口令对的轮询不受影响');
  assert.equal(lobby.start({ code: host.code, token: host.token }).phase, 'playing');
  lobby.stop();
});

test('超时自动过牌或弃牌，连续两次标成暂离；点"我回来了"恢复', async () => {
  const { lobby, host, friend, R } = room();
  lobby.start({ code: host.code, token: host.token });
  // 房主一直出牌，朋友从不出手
  let stop = false;
  (async () => {
    while (!stop) {
      const g = R.game;
      if (g.toAct === 0 && !g.roundOver && g.stage !== 'complete' && g.stage !== 'idle') {
        const la = E.legalActions(g);
        try { lobby.act({ code: host.code, token: host.token, hand: g.handNo, n: g.log.length, action: { type: la.canCheck ? 'check' : 'call' } }); } catch { /* 局面刚变 */ }
      }
      await sleep(1);
    }
  })();
  await until(() => R.seats[1].away, 15000);
  const autos = R.game.log.filter((e) => e.t === 'act' && e.seat === 1);
  assert.ok(R.seats[1].misses >= 2);
  for (const e of autos) assert.ok(e.a === 'check' || e.a === 'fold', '超时只会过牌或弃牌');
  lobby.back({ code: host.code, token: friend.token });
  assert.equal(R.seats[1].away, false);
  stop = true;
  lobby.stop();
});

test('打很多手：筹码守恒，输光的机器人自动补码，离开的人下一手让出座位', async () => {
  const { lobby, host, friend, R } = room();
  lobby.start({ code: host.code, token: host.token });
  let stop = false;
  let left = false;
  let acted = 0;
  const players = [[0, host], [1, friend]];
  (async () => {
    let k = 0;
    while (!stop) {
      const g = R.game;
      for (const [seat, who] of players) {
        if (R.seats[seat].kind !== 'human' || g.toAct !== seat || g.roundOver || g.stage === 'complete' || g.stage === 'idle') continue;
        const la = E.legalActions(g);
        const r = k++ % 7;
        const action = r === 0 && la.canRaise ? { type: 'raise', amount: la.maxTo } : r < 3 && la.canRaise ? { type: 'raise', amount: la.minTo } : la.canCheck ? { type: 'check' } : r === 6 ? { type: 'fold' } : { type: 'call' };
        try { lobby.act({ code: host.code, token: who.token, hand: g.handNo, n: g.log.length, action }); acted++; } catch { /* 局面刚变 */ }
      }
      for (const [seat, who] of players) {
        const p = R.game.players[seat];
        if (R.seats[seat].kind === 'human' && p.chips === 0 && !R.seats[seat].pending && (R.game.stage === 'complete' || p.out)) lobby.rebuy({ code: host.code, token: who.token });
      }
      if (!left) assert.equal(total(R), buyins(R), '筹码不会凭空多出或消失（离开的人带走自己的筹码，之后不再核对）');
      await sleep(1);
    }
  })();
  await until(() => R.game.handNo >= 25, 30000);
  assert.ok(acted > 20);
  // 朋友离开：这手里替他弃牌，下一手开始前座位空出来
  const before = R.game.handNo;
  left = true;
  lobby.leave({ code: host.code, token: friend.token });
  assert.equal(err(() => lobby.leave({ code: host.code, token: host.token })), 'host');
  await until(() => R.game.handNo > before + 1, 10000);
  assert.equal(R.seats[1].kind, 'open');
  assert.equal(R.game.players[1].out, true);
  assert.equal(err(() => lobby.act({ code: host.code, token: friend.token, action: { type: 'fold' } })), 'no_room');
  // 新朋友可以坐进空出来的座位
  const f2 = lobby.join({ code: host.code, name: '小王' });
  assert.equal(f2.seat, 1);
  stop = true;
  lobby.stop();
});

test('长轮询：有变化马上返回，没变化挂着；关房间时通知所有人', async () => {
  const { lobby, host, friend } = room();
  const first = await new Promise((r) => lobby.poll({ code: host.code, token: friend.token, ver: 0 }, r));
  assert.equal(first.phase, 'lobby');
  assert.equal(first.seats[0].name, '小王');
  assert.equal(first.seats[3].host, true);
  assert.equal(first.invite, undefined, '邀请地址只给房主');
  let got = null;
  lobby.poll({ code: host.code, token: friend.token, ver: first.ver }, (d) => { got = d; });
  await sleep(20);
  assert.equal(got, null, '没变化时不返回');
  lobby.start({ code: host.code, token: host.token });
  await until(() => got);
  assert.equal(got.phase, 'playing');
  let closed = null;
  lobby.poll({ code: host.code, token: friend.token, ver: -2 }, () => {});
  const ver = lobby.room(host.code).ver;
  lobby.poll({ code: host.code, token: friend.token, ver }, (d) => { closed = d; });
  lobby.close({ code: host.code, token: host.token });
  assert.deepEqual(closed, { closed: 'closed' });
  assert.equal(lobby.rooms(), 0);
  lobby.stop();
});

test('节奏：给网页播动画留的时间不短于动画本身', () => {
  // js/ui/app.js：发 6 人的牌约 150 + 11×85 + 420 毫秒，再翻开自己的牌 60 + 80 + 450；翻牌 3 张 150 + 2×250 + 850
  assert.ok(PACE.deal >= 150 + 11 * 85 + 420 + 60 + 80 + 450);
  assert.ok(PACE.flop >= 150 + 2 * 250 + 850);
  assert.ok(PACE.street >= 150 + 850);
});

// ---------- 服务器：联机模式下谁能用什么 ----------
async function serve(open) {
  const lobby = createLobby({ pace: FAST });
  const app = createServer({ brains: { list: [], byId: {} }, env: {}, lobby, open });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  return { lobby, app, base, close: () => { lobby.stop(); app.close(); } };
}
// fetch 不让改 Host 头：用 node:http 发
import http from 'node:http';
function req(base, path, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(base + path);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let s = '';
      res.on('data', (c) => (s += c));
      res.on('end', () => resolve({ status: res.statusCode, text: s, json: () => JSON.parse(s) }));
    });
    r.on('error', reject);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

test('联机模式：朋友（别的主机名、经过隧道）只能打开网页和房间接口', async () => {
  const t = await serve(true);
  try {
    const lan = { host: '192.168.1.5:8080' };
    const page = await req(t.base, '/?room=ABCDEF', { headers: lan });
    assert.equal(page.status, 200);
    assert.match(page.text, /holdem-online" content="guest"/);
    assert.doesNotMatch(page.text, /holdem-server/);
    const local = await req(t.base, '/');
    assert.match(local.text, /holdem-server/);
    assert.match(local.text, /holdem-online" content="host-open"/);
    assert.equal((await req(t.base, '/api/brains', { headers: lan })).status, 403);
    assert.equal((await req(t.base, '/api/stats', { headers: lan })).status, 403);
    const tunnel = { host: 'localhost:8080', 'cf-connecting-ip': '203.0.113.9' };
    assert.equal((await req(t.base, '/api/brains', { headers: tunnel })).status, 403, '隧道转进来的请求不算本机');
    assert.equal((await req(t.base, '/api/online/create', { method: 'POST', headers: tunnel, body: { seats: ['friend'] } })).status, 403);
    assert.equal((await req(t.base, '/api/online/create', { method: 'POST', headers: lan, body: { seats: ['friend'] } })).status, 403);
    // 房主在本机开房，朋友从局域网加入、轮询
    const made = await req(t.base, '/api/online/create', { method: 'POST', body: { name: '房主', seats: ['friend', 'tag'] } });
    assert.equal(made.status, 200);
    const { code } = made.json();
    const joined = await req(t.base, '/api/online/join', { method: 'POST', headers: { ...lan, origin: 'http://192.168.1.5:8080' }, body: { code, name: '小王' } });
    assert.equal(joined.status, 200);
    const polled = await req(t.base, '/api/online/poll', { method: 'POST', headers: lan, body: { code, token: joined.json().token, ver: 0 } });
    assert.equal(polled.status, 200);
    assert.equal(polled.json().seats[0].name, '小王');
    // 别的网站借朋友的浏览器发请求：来源不对，拒绝
    const csrf = await req(t.base, '/api/online/join', { method: 'POST', headers: { ...lan, origin: 'https://evil.example' }, body: { code, name: 'x' } });
    assert.equal(csrf.status, 403);
    assert.equal((await req(t.base, '/api/online/join', { method: 'POST', headers: { ...lan, 'content-type': 'text/plain' }, body: { code } })).status, 415);
    assert.equal((await req(t.base, '/server/online.mjs', { headers: lan })).status, 404);
  } finally {
    t.close();
  }
});

test('普通模式（npm start）：联机接口也只认本机', async () => {
  const t = await serve(false);
  try {
    assert.equal((await req(t.base, '/', { headers: { host: '192.168.1.5:8080' } })).status, 403);
    assert.equal((await req(t.base, '/api/online/join', { method: 'POST', headers: { host: '192.168.1.5:8080' }, body: { code: 'AAAAAA' } })).status, 403);
    const made = await req(t.base, '/api/online/create', { method: 'POST', body: { seats: ['friend'] } });
    assert.equal(made.status, 200);
    assert.equal((await req(t.base, '/api/online/nope', { method: 'POST', body: {} })).status, 404);
    assert.equal((await req(t.base, '/api/online/poll', { method: 'POST', body: { code: made.json().code, token: 'bad' } })).status, 404);
  } finally {
    t.close();
  }
});

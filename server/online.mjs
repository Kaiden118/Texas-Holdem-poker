// 联机房间：这台电脑上的服务器当房主——洗牌、发牌、替机器人出牌、给真人计时。
// 每个人只收到自己那一份视图：别人的底牌在摊牌前一律是 null，牌堆和随机种子从不发出；视图还转成"自己坐 0 号位"，网页照单机的样子画。
// 传输用长轮询（POST /api/online/poll）：Cloudflare 的免费快速隧道不支持 SSE，长轮询经过任何代理都能用。
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as E from '../js/engine/game.js';
import { rotateView } from '../js/engine/rotate.js';
import { decide } from '../js/ai/strategy.js';
import { makeHabit, thinkMs } from '../js/ai/persona.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉了容易看错的 0 O 1 I
const STYLE_KEYS = ['tag', 'lag', 'station', 'rock', 'pro'];
const BOT_NAMES = { tag: '老周', lag: '阿凯', station: '小美', rock: '石头', pro: '阿杰' };
const MYSTERY_NAMES = ['阿明', '小林', '老陈', '大刘', '小雨', '阿宁', '老赵', '小唐', '阿彬', '小乔'];
export const CHIP_OPTIONS = [1000, 2000, 4000];
export const TURN_OPTIONS = [20, 30, 60];
export const MAX_ROOMS = 8;
const NAME_MAX = 12;
const POLL_MS = 25000; // 一次长轮询最多挂这么久（Cloudflare 100 秒没响应会断）
const ONLINE_MS = 8000; // 这么久没来轮询就算断线
const GONE_MS = 15000; // 断线这么久，轮到他时不再等满限时
const IDLE_MS = 30 * 60 * 1000; // 房间里没有真人在线这么久，自动关掉

// 每一步之前留给网页播动画的时间（毫秒）：发牌、筹码飞进底池、翻公共牌、摊牌，时长见 js/ui/app.js 的 playEvents
export const PACE = { deal: 2400, flop: 1700, street: 1200, act: 300, round: 900, hand: 5500, showdown: 8000, quick: 1200 };

export class OnlineError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const fail = (code, message, status) => { throw new OnlineError(code, message, status); };

// 昵称：去掉控制字符和改变文字方向的字符，最多 12 个字
export function cleanName(s) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, NAME_MAX).join('');
}

const sameToken = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
};

// pace：所有等待时间乘上它（测试里调小）；invite：房主看到的邀请地址
export function createLobby({ pace = 1, now = Date.now, rng = Math.random, invite = () => ({ open: false, urls: [] }) } = {}) {
  const rooms = new Map();
  let misses = []; // 最近一分钟里猜错房间号 / 口令的时刻，防止有人挨个试
  const wait = (fn, ms) => setTimeout(fn, Math.max(0, ms));

  function newCode() {
    let code;
    do code = Array.from(randomBytes(6), (b) => CODE_CHARS[b & 31]).join('');
    while (rooms.has(code));
    return code;
  }
  const newToken = () => randomBytes(18).toString('base64url');

  // 一分钟里猜错 30 次就暂停：加入房间一律拒绝。已经坐下的人（口令对）不受影响，乱试的人拖不垮牌局
  function tripped() {
    const t = now();
    misses = misses.filter((x) => t - x < 60000);
    return misses.length >= 30;
  }
  const getRoom = (code) => rooms.get(String(code || '').toUpperCase());
  function seatOf(room, token) {
    return room.seats.findIndex((s) => s.kind === 'human' && sameToken(s.token, token));
  }
  // 房间号不对和口令不对给同一个回答：不让人借此试出哪些房间存在
  function auth(body) {
    const room = getRoom(body && body.code);
    const i = room ? seatOf(room, body.token) : -1;
    if (i >= 0) return [room, i, room.seats[i]];
    if (tripped()) fail('slow_down', '试错次数太多，等一分钟再试', 429);
    misses.push(now());
    fail('no_room', '没有这个房间，或者你已经不在这个房间里了', 404);
  }

  const online = (s) => s.kind === 'human' && (s.polls > 0 || now() - s.seen < ONLINE_MS);
  const humansOnline = (room) => room.seats.some(online);
  const safe = (g) => g.stage === 'idle' || g.stage === 'complete'; // 不在一手牌中间：筹码可以直接到账

  // ---------- 状态推送 ----------
  // touch：只是人员或设置变了（谁进来、谁断线），牌局的计时不动
  function touch(room) {
    room.ver++;
    room.touched = now();
    flush(room);
  }
  // moved：牌局往前走了一步，重新安排下一步，再推送
  function moved(room, lead) {
    room.ver++;
    room.touched = now();
    pump(room, lead);
    flush(room);
  }
  function flush(room) {
    const list = room.waiters;
    room.waiters = [];
    for (const w of list) w.done(payload(room, w.i));
  }

  // 发给第 i 个座位的人：转成他坐 0 号位
  function payload(room, i) {
    const g = room.game;
    const N = room.seats.length;
    const s = room.seats[i];
    const t = now();
    const rot = (j) => (j - i + N) % N;
    const game = rotateView(E.viewFor(g, i), i);
    game.gid = room.gid;
    const seats = [];
    for (let k = 0; k < N; k++) {
      const j = (k + i) % N;
      const x = room.seats[j];
      const p = g.players[j];
      seats.push({
        kind: x.kind,
        name: x.kind === 'open' ? '空位' : p.name,
        host: !!x.host,
        online: x.kind === 'human' ? online(x) : x.kind === 'bot',
        away: !!x.away,
        leaving: !!x.leaving,
        net: x.kind === 'open' ? 0 : p.chips + (safe(g) ? 0 : p.committed) + (x.pending || 0) - x.buyins, // 一手结束后 committed 已经算进赢家的筹码
        pending: x.pending || 0,
      });
    }
    const out = {
      ver: room.ver,
      code: room.code,
      phase: room.phase,
      waiting: room.waiting || null,
      me: { host: !!s.host, away: !!s.away, pending: s.pending || 0 },
      settings: { ...room.settings },
      seats,
      turn: room.turn ? { seat: rot(room.turn.seat), start: Math.max(0, room.turn.start - t), left: Math.max(0, room.turn.ends - t), total: room.turn.ends - room.turn.start } : null,
      next: room.next ? Math.max(0, room.next - t) : null,
      game,
    };
    if (s.host) out.invite = invite(room.code);
    return out;
  }

  // ---------- 牌局推进：每个房间只有一个定时器 ----------
  function pump(room, lead = 0) {
    clearTimeout(room.timer);
    room.timer = null;
    room.turn = null;
    room.next = null;
    const g = room.game;
    if (room.phase !== 'playing' || room.waiting) return;
    if (g.stage === 'complete') {
      const ms = (g.results && g.results.showdown ? PACE.showdown : PACE.hand) * pace;
      room.next = now() + ms;
      room.timer = wait(() => beginHand(room), ms);
      return;
    }
    if (g.roundOver) {
      // 这一轮下注结束：等筹码收进底池（刚发完的公共牌也要等翻开），再发下一条街
      room.timer = wait(() => {
        E.advance(g);
        moved(room, g.stage === 'complete' ? 0 : g.stage === 'flop' ? PACE.flop : PACE.street);
      }, Math.max(PACE.round, lead + 300) * pace);
      return;
    }
    const i = g.toAct;
    const s = room.seats[i];
    const key = g.handNo + ':' + g.log.length;
    if (s.kind === 'bot') {
      const d = decide(E.viewFor(g, i), g.players[i].style || 'pro', { habit: s.habit, rng });
      // 真人都弃牌了，机器人之间打得快一些
      const watching = room.seats.some((x, j) => x.kind === 'human' && !g.players[j].out && !g.players[j].folded);
      const ms = (lead + thinkMs(d, s.habit, rng) * (watching ? 1 : 0.6)) * pace;
      room.timer = wait(() => {
        if (g.handNo + ':' + g.log.length !== key || g.toAct !== i) return;
        play(room, i, E.normalizeAction(g, d.action));
      }, ms);
      return;
    }
    // 真人：正常给满限时；要走的人马上弃牌；暂离或断线很久的人，稍等一下就自动过牌或弃牌
    let total;
    if (s.kind !== 'human' || s.leaving) total = 0;
    else if (s.away || (!online(s) && now() - s.seen > GONE_MS)) total = PACE.quick;
    else total = room.settings.turn * 1000;
    const start = now() + lead * pace;
    room.turn = { seat: i, start, ends: start + total * pace };
    room.timer = wait(() => {
      if (g.handNo + ':' + g.log.length !== key || g.toAct !== i) return;
      if (s.kind === 'human' && !s.leaving && !s.away) {
        s.misses = (s.misses || 0) + 1;
        if (s.misses >= 2) s.away = true; // 连续两次超时：标成暂离，之后轮到他就自动出
      }
      const la = E.legalActions(g);
      play(room, i, la.canCheck && !s.leaving ? { type: 'check' } : { type: 'fold' });
    }, room.turn.ends - now());
  }

  function play(room, i, action) {
    E.applyAction(room.game, i, action);
    moved(room, PACE.act);
  }

  function openSeat(room, i) {
    const p = room.game.players[i];
    room.seats[i] = { kind: 'open', buyins: 0 };
    Object.assign(p, { name: '空位', kind: 'open', brain: null, style: null, secret: false, chips: 0, out: true });
  }

  // 筹码到账：不在一手牌中间就马上到，否则下一手开始前到
  function credit(room, i, amount) {
    const s = room.seats[i];
    const p = room.game.players[i];
    s.buyins += amount;
    if (!safe(room.game)) s.pending = (s.pending || 0) + amount;
    else {
      p.chips += amount;
      if (room.game.stage === 'idle') p.out = p.chips <= 0; // 还没发过牌：马上算在座。刚打完的这手里他不在，仍按离桌显示
    }
  }

  function beginHand(room) {
    const g = room.game;
    if (room.phase !== 'playing' || !safe(g)) return;
    // 走了的人让出座位；补码的筹码到账；输光的机器人自动补码，牌桌一直有人
    room.seats.forEach((s, i) => {
      const p = g.players[i];
      if (s.kind === 'human' && s.leaving) return openSeat(room, i);
      if (s.pending) {
        p.chips += s.pending;
        s.pending = 0;
      }
      if (s.kind === 'bot' && p.chips <= 0) {
        p.chips = room.settings.chips;
        s.buyins += room.settings.chips;
      }
    });
    // 至少一位真人有筹码、而且在线，才发下一手；否则等人（有人补码、加入或回来时接着打）
    const humanReady = room.seats.some((s, i) => s.kind === 'human' && g.players[i].chips > 0 && online(s));
    if (!E.canStartHand(g) || !humanReady) {
      room.waiting = !humansOnline(room) ? 'offline' : 'players';
      return moved(room, 0);
    }
    room.waiting = null;
    let opts = {};
    if (room.firstHand) {
      room.firstHand = false;
      const can = g.players.filter((p) => p.chips > 0).map((p) => p.seat);
      opts = { button: can[Math.floor(rng() * can.length)] };
    }
    E.startHand(g, opts);
    moved(room, PACE.deal);
  }

  function resume(room) {
    if (room.phase === 'playing' && room.waiting && safe(room.game)) beginHand(room);
  }

  // ---------- 对外的操作 ----------
  // 开房（只有这台电脑自己能调用，见 server.mjs）。seats：其余座位，每个是 'friend' / 'random' / 风格名 / ''（空着）
  function create(body = {}) {
    if (rooms.size >= MAX_ROOMS) fail('too_many', `最多同时开 ${MAX_ROOMS} 个房间`, 409);
    const name = cleanName(body.name) || '房主';
    const chips = CHIP_OPTIONS.includes(body.chips) ? body.chips : 2000;
    const turn = TURN_OPTIONS.includes(body.turn) ? body.turn : 30;
    const rest = (Array.isArray(body.seats) ? body.seats : []).slice(0, 5).map(String).filter((x) => x === 'friend' || x === 'random' || STYLE_KEYS.includes(x));
    if (!rest.length) fail('no_seats', '至少要留一个座位给朋友或机器人');
    if (!rest.includes('friend')) fail('no_friend', '联机房间至少要给朋友留一个座位');
    const used = { [name]: 1 };
    const pool = MYSTERY_NAMES.slice().sort(() => rng() - 0.5);
    const seats = [{ kind: 'human', name, host: true, token: newToken(), buyins: chips, pending: 0, polls: 0, seen: now() }];
    const players = [{ name, kind: 'human', brain: 'human', chips }];
    for (const x of rest) {
      if (x === 'friend') {
        seats.push({ kind: 'open', buyins: 0 });
        players.push({ name: '空位', kind: 'open', chips: 0 });
        continue;
      }
      const secret = x === 'random';
      const style = secret ? STYLE_KEYS[Math.floor(rng() * STYLE_KEYS.length)] : x;
      let bot = secret ? pool.pop() : BOT_NAMES[style];
      used[bot] = (used[bot] || 0) + 1;
      if (used[bot] > 1) bot += used[bot];
      seats.push({ kind: 'bot', style, secret, habit: makeHabit(style, rng), buyins: chips });
      players.push({ name: bot, kind: 'bot', style, secret, brain: 'rule', chips });
    }
    const code = newCode();
    const room = {
      code,
      gid: 'room-' + code + '-' + randomBytes(3).toString('hex'),
      settings: { chips, turn, assist: body.assist !== false, sb: 10, bb: 20 },
      seats,
      game: E.createGame({ players, sb: 10, bb: 20, seed: randomBytes(4).readUInt32LE(0) >>> 1 }),
      phase: 'lobby',
      waiting: null,
      firstHand: true,
      ver: 1,
      timer: null,
      turn: null,
      next: null,
      waiters: [],
      touched: now(),
    };
    rooms.set(code, room);
    return { code, token: seats[0].token, seat: 0 };
  }

  function join(body = {}) {
    if (tripped()) fail('slow_down', '试错次数太多，等一分钟再试', 429);
    const room = getRoom(body.code);
    if (!room) {
      misses.push(now());
      fail('no_room', '没有这个房间（房间号不对，或者房主已经关了）', 404);
    }
    if (body.token) {
      const i = seatOf(room, body.token);
      if (i >= 0) {
        const s = room.seats[i];
        if (s.leaving) { s.leaving = false; touch(room); }
        return { code: room.code, token: s.token, seat: i, back: true };
      }
    }
    const name = cleanName(body.name);
    if (!name) fail('bad_name', '先起个昵称');
    const i = room.seats.findIndex((s) => s.kind === 'open');
    if (i < 0) fail('full', '房间满了', 409);
    const taken = new Set(room.game.players.filter((p, j) => room.seats[j].kind !== 'open').map((p) => p.name));
    let nm = name;
    for (let k = 2; taken.has(nm); k++) nm = name + k;
    room.seats[i] = { kind: 'human', name: nm, token: newToken(), buyins: 0, pending: 0, polls: 0, seen: now() };
    Object.assign(room.game.players[i], { name: nm, kind: 'human', brain: 'human', style: null, secret: false });
    credit(room, i, room.settings.chips);
    touch(room);
    resume(room);
    return { code: room.code, token: room.seats[i].token, seat: i };
  }

  function start(body) {
    const [room, , s] = auth(body);
    if (!s.host) fail('not_host', '只有房主能开始', 403);
    if (room.phase === 'playing') return payload(room, 0);
    room.phase = 'playing';
    beginHand(room);
    return payload(room, 0);
  }

  function act(body) {
    const [room, i, s] = auth(body);
    const g = room.game;
    if (room.phase !== 'playing' || g.toAct !== i || g.roundOver || safe(g)) fail('not_your_turn', '还没轮到你', 409);
    if (body.hand !== g.handNo || body.n !== g.log.length) fail('stale', '牌局刚刚变了，请按最新的局面再选', 409);
    const a = body.action || {};
    if (!['fold', 'check', 'call', 'raise'].includes(a.type)) fail('illegal', '不认识的动作');
    if (a.type === 'raise' && !Number.isSafeInteger(a.amount)) fail('illegal', '加注金额要是整数');
    try {
      E.applyAction(g, i, a.type === 'raise' ? { type: 'raise', amount: a.amount } : { type: a.type });
    } catch (e) {
      fail('illegal', e.message);
    }
    s.misses = 0;
    s.away = false;
    moved(room, PACE.act);
    return payload(room, i);
  }

  function rebuy(body) {
    const [room, i, s] = auth(body);
    const p = room.game.players[i];
    if (p.chips > 0 || s.pending > 0) fail('has_chips', '你还有筹码，不用补', 409);
    if (!safe(room.game) && !p.out) fail('in_hand', '这手打完再补码', 409);
    credit(room, i, room.settings.chips);
    touch(room);
    resume(room);
    return payload(room, i);
  }

  function back(body) {
    const [room, i, s] = auth(body);
    s.away = false;
    s.misses = 0;
    touch(room);
    return payload(room, i);
  }

  function leave(body) {
    const [room, i, s] = auth(body);
    if (s.host) fail('host', '房主请用"关闭房间"', 409);
    const g = room.game;
    if (room.phase === 'lobby' || g.stage === 'idle') {
      openSeat(room, i);
      touch(room);
    } else {
      s.leaving = true; // 这手里还有牌就由服务器替他弃掉，下一手开始前让出座位
      if (g.toAct === i && !g.roundOver && !safe(g)) play(room, i, { type: 'fold' });
      else touch(room);
    }
    for (const w of room.waiters.filter((w) => w.i === i)) w.done({ left: true });
    room.waiters = room.waiters.filter((w) => w.i !== i);
    return { ok: true };
  }

  function closeRoom(room, why = 'closed') {
    clearTimeout(room.timer);
    room.timer = null;
    rooms.delete(room.code);
    const list = room.waiters;
    room.waiters = [];
    for (const w of list) w.done({ closed: why });
  }
  function close(body) {
    const [room, , s] = auth(body);
    if (!s.host) fail('not_host', '只有房主能关闭房间', 403);
    closeRoom(room);
    return { ok: true };
  }

  // 长轮询：版本号和服务器不同就马上回，否则等到有变化或 25 秒。返回取消函数（连接断了时调用）
  function poll(body, done) {
    const [room, i, s] = auth(body);
    const was = online(s);
    s.seen = now();
    s.polls = (s.polls || 0) + 1;
    let over = false;
    const end = () => {
      if (over) return false;
      over = true;
      s.polls--;
      s.seen = now();
      return true;
    };
    const w = { i, done: (data) => { if (end()) { clearTimeout(w.timer); done(data); } } };
    if (!was) {
      touch(room); // 他回来了：告诉其他人
      resume(room);
    }
    if (body.ver !== room.ver) {
      w.done(payload(room, i));
      return () => {};
    }
    w.timer = setTimeout(() => {
      room.waiters = room.waiters.filter((x) => x !== w);
      w.done(payload(room, i));
    }, POLL_MS);
    room.waiters.push(w);
    return () => {
      clearTimeout(w.timer);
      room.waiters = room.waiters.filter((x) => x !== w);
      end();
    };
  }

  // 定期检查：谁断线了要告诉其他人；没人在的房间关掉
  const seen = new WeakMap();
  const sweep = setInterval(() => {
    for (const room of [...rooms.values()]) {
      const sig = room.seats.map((s) => (online(s) ? 1 : 0)).join('');
      if (seen.get(room) !== undefined && seen.get(room) !== sig) touch(room);
      seen.set(room, sig);
      if (humansOnline(room)) room.alive = now();
      else if (now() - (room.alive || room.touched) > IDLE_MS) closeRoom(room, 'idle');
    }
  }, 2000);
  sweep.unref?.();

  return {
    create, join, start, act, rebuy, back, leave, close, poll,
    rooms: () => rooms.size,
    room: (code) => rooms.get(code), // 测试用
    stop() {
      clearInterval(sweep);
      for (const room of [...rooms.values()]) closeRoom(room, 'stopped');
    },
  };
}

// 主控制器：牌局循环 + 渲染。真人固定坐 0 号位。
import * as E from '../engine/game.js';
import { rankOf, suitOf, SUITS, SUIT_SYMBOL, RANK_LABEL } from '../engine/cards.js';
import { decide, STYLES, actionLabel } from '../ai/strategy.js';
import { prepare, grade as gradeStep, handVerdict } from '../ai/review.js';
import { brainDecide, brainExplain, getSample, getServerBrains, ERROR_TEXT, isFatal, THINK_LIMIT_MS } from '../ai/llm.js';
import { logLines, showdownNotes } from '../ai/describe.js';
import { makeFx } from './fx.js';
import { makeSound } from './sound.js';
import { avatar } from './avatars.js';
import { LESSONS, renderLesson, SCRIPT } from './tutorial.js';
import { renderReview, badge, flatSteps, tryAgain } from './review-view.js';
import { makeStatsStore } from '../stats/store.js';
import { makeHabit, thinkMs } from '../ai/persona.js';
import { handRecord, gameMeta, newGameId, summarize } from '../stats/record.js';
import { statsHTML, handsTableHTML, mountCharts } from './stats-view.js';
import { onlineMode, call as netCall, connect, saved as savedRooms } from '../net/online.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Number(n).toLocaleString('zh-CN');

export const PERSONAS = { tag: { name: '老周' }, lag: { name: '阿凯' }, station: { name: '小美' }, rock: { name: '石头' }, pro: { name: '阿杰' } };
const STYLE_OPTIONS = [['', '空座'], ['random', '随机'], ['tag', '稳健型'], ['lag', '激进型'], ['station', '跟注站'], ['rock', '紧弱型'], ['pro', '均衡型']];
const RANDOM_DESC = '开局时从 5 种里随机抽，不公开';
const STYLE_KEYS = ['tag', 'lag', 'station', 'rock', 'pro'];
// 随机座位用的名字：和风格无关，避免从名字猜出类型
const MYSTERY_NAMES = ['阿明', '小林', '老陈', '大刘', '小雨', '阿宁', '老赵', '小唐', '阿彬', '小乔'];
const BOT_COLORS = ['#6b7a8f', '#3b6ea5', '#a05a7a', '#4a7a5a', '#8c6b4f', '#5f6f76'];

// 某个"大脑"的显示名
function brainName(brain) {
  if (!brain || brain === 'rule') return '规则机器人';
  if (brain === 'page-claude') return 'Claude';
  const b = (S.brains || []).find((x) => 'srv:' + x.id === brain);
  return b ? b.name : brain.slice(4);
}
// 现在能不能用：网页内置 Claude 要有 sample；服务器上的要已配置好
const LIMIT_S = THINK_LIMIT_MS / 1000;
const SLOW_STRIKES = 3; // 连续这么多次超时，这一局里就不再找它
function brainUsable(brain) {
  if (!brain || brain === 'rule' || S.off[brain] || (S.slow[brain] || 0) >= SLOW_STRIKES) return false;
  if (brain === 'page-claude') return !!S.sample;
  const b = (S.brains || []).find((x) => 'srv:' + x.id === brain);
  return !!(b && b.ready);
}
function brainOptions(cur) {
  const opts = [['rule', '规则机器人', false]];
  // 网页内置 Claude 只在 claude.ai 上有；别的地方（本地运行、GitHub Pages）不列出来
  if (window.claude) opts.push(['page-claude', 'Claude（网页内置）' + (S.sample ? '' : '·当前不可用'), !S.sample]);
  for (const b of S.brains || []) opts.push(['srv:' + b.id, `${b.name}${b.model ? '（' + b.model + '）' : ''}${b.ready ? '' : '·未配置'}`, !b.ready]);
  if (cur && !opts.some((o) => o[0] === cur)) opts.push([cur, brainName(cur) + '·不可用', true]);
  return opts;
}
function migrateSeats(seats) {
  return (seats || []).map((x) => (typeof x === 'string' ? (x === 'llm' ? { style: 'pro', brain: 'page-claude' } : { style: x, brain: 'rule' }) : { style: x.style || '', brain: x.brain || 'rule' }));
}

const store = {
  get(k, d) { try { const v = localStorage.getItem('holdem.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('holdem.' + k, JSON.stringify(v)); } catch { /* 无痕模式等 */ } },
};

const S = {
  view: 'learn',
  lessonId: 1,
  settings: {
    seats: [{ style: 'tag', brain: 'rule' }, { style: 'lag', brain: 'rule' }, { style: 'station', brain: 'rule' }, { style: 'pro', brain: 'rule' }, { style: '', brain: 'rule' }],
    chips: 2000, assist: 'auto', tier: 'quick', saveFolded: true, explainBrain: 'page-claude', sound: true,
    room: { name: '', seats: ['friend', 'friend', 'tag', '', ''], chips: 2000, turn: 30, assist: true }, // 开联机房间的设置
  },
  game: null,
  gmeta: null, // 这一局的战绩编号和开局时间 { id, t0 }
  habits: {}, // 每个机器人座位自己的习惯（出手快慢、下注大小、会不会慢打），见 js/ai/persona.js
  lesson: null, // 教程牌局：{ id, step, bot: {preflop:0,...}, msg, shake }
  notes: [],
  over: null,
  setup: false,
  advice: null,
  adviceKey: '',
  adviceAsked: false,
  raiseTo: 0,
  thinking: -1,
  llmCtrl: null,
  thinkAt: 0, // 模型这一步开始计时的时刻
  off: {}, // 这一局里出过致命错误、停用的大脑
  slow: {}, // 每个大脑连续超时的次数
  sample: null,
  brains: null, // 本地服务器上配置的模型；没有服务器时是 null
  claudeText: '',
  claudeBusy: false,
  progress: store.get('progress', {}),
  stats: { n: 0, score: 0 }, // 这一局里你的决策步数和得分之和（准确率 = score / n）
  spot: null, // 当前这一步的复盘数据（和助手建议同一次计算）
  hand: null, // 进行中这手牌的复盘记录
  history: [], // 打完的牌：{ handNo, start, net, lines, decisions: [{ spot, action, result, view }] }，最多 30 手
  rv: null, // 复盘界面的状态
  online: null, // 联机：{ code, token, d: 服务器发来的最新状态, recvAt, conn, busy, net, err }。S.game 是服务器给的视图（自己坐 0 号位）
};

// ---------- 工具 ----------
const SUIT_CN = { s: '黑桃', h: '红心', d: '方块', c: '梅花' };
function cardHtml(c, cls = '', style = '') {
  const st = style ? ` style="${style}"` : '';
  if (c === undefined) return `<div class="card slot ${cls}"${st}></div>`;
  if (c === null) return `<div class="card back ${cls}"${st} aria-label="背面朝上的牌"></div>`;
  const s = SUITS[suitOf(c)];
  const r = RANK_LABEL[rankOf(c)];
  return `<div class="card ${s === 'h' || s === 'd' ? 'red' : ''} ${cls}"${st} aria-label="${SUIT_CN[s]}${r}"><span class="r">${r}</span><span class="s">${SUIT_SYMBOL[s]}</span></div>`;
}
export { cardHtml };

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3800);
}

const nameOf = (seat) => (seat === 0 ? '你' : S.game.players[seat].name);
// 这一步的标识：同一局、同一手、同一个时刻。联机时每次更新都是新对象，不能拿对象本身比
const turnKey = (g) => (g.gid || '') + ':' + g.handNo + ':' + g.log.length;
const assistAllowed = () => !S.online || !!S.online.d?.settings.assist;
const hidden = (p) => !!(p.secret && S.game && !S.game.revealed);
const personaKey = (p) => (p.kind === 'human' ? (p.seat === 0 ? 'human' : 'friend') : p.kind === 'llm' ? 'llm' : hidden(p) ? 'anon' : p.style);
const styleName = (p) => {
  if (p.kind === 'human' || p.kind === 'open') return '';
  const st = hidden(p) ? '类型未知' : (STYLES[p.style]?.name || '') + (p.secret ? '（随机）' : '');
  return p.kind === 'llm' ? `${st} · 模型` : st;
};
const avatarOf = (p) => avatar(personaKey(p), p.kind === 'llm' || hidden(p) || personaKey(p) === 'friend' ? BOT_COLORS[(p.seat || 0) % BOT_COLORS.length] : undefined, [...(p.name || '友')][0]);

function revealStyles(silent) {
  const g = S.game;
  if (!g || g.revealed || !g.players.some((p) => p.secret)) return;
  g.revealed = true;
  if (!silent) toast('对手类型：' + g.players.filter((p) => p.secret).map((p) => `${p.name} = ${STYLES[p.style].name}`).join('，'));
}

// ---------- 牌局循环 ----------
let token = 0;
function schedule(fn, ms) {
  const t = ++token;
  setTimeout(() => { if (t === token) fn(); }, ms);
}

function step() {
  render();
  const g = S.game;
  if (!g || S.over || S.online) return; // 联机时牌局在房主的服务器上推进
  if (g.stage === 'complete') return onHandComplete();
  const busy = Math.max(0, until() - performance.now()); // 牌还在发、在翻：等翻开了再发下一张、再行动
  if (g.roundOver) return schedule(() => { E.advance(g); step(); }, Math.max(800, busy + 300));
  const p = g.players[g.toAct];
  if (p.kind === 'human') return busy > 0 ? schedule(prepareHumanTurn, busy + 30) : prepareHumanTurn();
  // 教程里机器人固定想 0.8 到 1.5 秒；平时先停一下，想多久由 botAct 按这一步难不难、押得大不大来定
  schedule(() => botAct(g.toAct), busy + (S.lesson ? 800 + Math.random() * 700 : 250));
}

// 网页内置 Claude 这个页面里是否已经调用过（第一次可能先弹授权，限时放宽）
let claudeAsked = false;
const FIRST_CALL_MS = 60000;

async function botAct(seat) {
  const g = S.game;
  if (!g || g.toAct !== seat) return;
  const p = g.players[seat];
  const hand = g.handNo;
  const view = E.viewFor(g, seat);
  let res = null;
  let asked = false; // 这一步问过模型
  if (S.lesson) {
    const list = SCRIPT.bot[g.stage] || [];
    const i = S.lesson.bot[g.stage] || 0;
    if (list[i]) { res = { action: list[i], reasons: list[i].why ? [list[i].why] : [], src: 'script' }; S.lesson.bot[g.stage] = i + 1; }
  } else if (p.kind === 'llm' && brainUsable(p.brain) && !(S.settings.saveFolded && g.players[0].folded)) {
    const ctrl = new AbortController();
    asked = true;
    S.thinking = seat;
    S.llmCtrl = ctrl;
    // 网页内置 Claude 在这个页面的第一次调用可能先弹授权：这一次不显示倒计时、最多等 60 秒，免得用户还在看弹窗就超时
    const first = p.brain === 'page-claude' && !claudeAsked;
    S.thinkAt = first ? 0 : performance.now();
    render();
    try {
      const r = await brainDecide(p.brain, view, { signal: ctrl.signal, tier: S.settings.tier, ms: first ? FIRST_CALL_MS : undefined });
      res = { action: r.action, reasons: r.why ? [r.why] : [], src: 'llm', by: brainName(p.brain) };
      S.slow[p.brain] = 0;
      if (first) claudeAsked = true;
    } catch (e) {
      if (first && e?.code !== 'cancelled') claudeAsked = true; // 跳过的那次可能还没授权，下次仍按第一次算
      onBrainError(p.brain, e);
    }
    if (S.llmCtrl === ctrl) {
      S.thinking = -1;
      S.llmCtrl = null;
      S.thinkAt = 0;
    }
    if (S.game !== g || g.handNo !== hand || g.toAct !== seat) return;
  }
  let wait = 0;
  if (!res) {
    const t0 = performance.now();
    const habit = S.lesson ? null : S.habits[seat] || (S.habits[seat] = makeHabit(p.style));
    const d = decide(view, p.style || 'pro', { habit });
    res = { action: d.action, reasons: d.reasons, src: p.kind === 'llm' ? 'fallback' : 'rule' };
    // 模型已经实打实想过（没答上才由规则代打）就不再等；否则像真人一样按难度想一会儿。你弃牌后旁观时快一些
    if (habit && !asked) wait = thinkMs(d, habit) * (g.players[0].folded ? 0.6 : 1) - (performance.now() - t0);
  }
  if (wait > 30) return schedule(() => { if (S.game === g && g.handNo === hand && g.toAct === seat && !S.over) finishBot(g, seat, res); }, wait);
  finishBot(g, seat, res);
}

function finishBot(g, seat, res) {
  const la = E.legalActions(g);
  const action = E.normalizeAction(g, res.action);
  const label = actionLabel(action, la);
  S.notes.push({ seat, stage: g.stage, label, reasons: res.reasons, src: res.src, by: res.by });
  E.applyAction(g, seat, action);
  step();
}

function onBrainError(brain, e) {
  const code = e && e.code ? e.code : 'upstream';
  const name = brainName(brain);
  if (code === 'cancelled') return toast(`已跳过 ${name}，这一步由规则代打`);
  if (code === 'timeout') {
    const n = (S.slow[brain] = (S.slow[brain] || 0) + 1);
    if (n >= SLOW_STRIKES) return toast(`${name} 连续 ${n} 次超过 ${LIMIT_S} 秒没出牌，这一局里它的座位改由规则代打。`);
    return toast(`${name} 超过 ${LIMIT_S} 秒没出牌，这一步由规则代打`);
  }
  if (isFatal(code) || (brain === 'page-claude' && code === 'rate_limited')) {
    S.off[brain] = code;
    toast(`${name}：${ERROR_TEXT[code] || e.message || '暂时不可用'}。这一局里它的座位改由规则代打。`);
  } else toast(`${name} 这一步没给出有效答复（${ERROR_TEXT[code] || code}），由规则代打`);
}

function prepareHumanTurn() {
  const g = S.game;
  const la = E.legalActions(g);
  const key = turnKey(g);
  if (S.adviceKey !== key) {
    S.adviceKey = key;
    S.advice = null;
    S.spot = null;
    S.adviceAsked = false;
    S.claudeText = '';
    S.raiseTo = la.canRaise ? defaultRaise(la) : 0;
    if (S.lesson) {
      const exp = SCRIPT.steps[S.lesson.step]?.expect;
      if (exp && exp.type === 'raise') S.raiseTo = exp.amount;
    }
  }
  render();
  if (!S.lesson && assistAllowed() && S.settings.assist !== 'off' && (S.settings.assist === 'auto' || S.adviceAsked) && !S.advice) computeAdvice();
}

function computeAdvice() {
  if (!assistAllowed()) return;
  const key = S.adviceKey;
  setTimeout(() => {
    const g = S.game; // 联机时这期间可能换了新对象：按这一步的标识认
    if (!g || S.adviceKey !== key || turnKey(g) !== key || g.toAct !== 0) return;
    const r = prepare(E.viewFor(g, 0));
    S.advice = r && r.advice;
    S.spot = r && r.spot;
    if (S.advice && S.advice.action.type === 'raise') S.raiseTo = S.advice.action.amount;
    render();
  }, 20);
}

function defaultRaise(la) {
  const pot = la.pot;
  const to = la.isBet ? Math.round((pot * 2) / 3 / 10) * 10 : la.currentBet * 3;
  return Math.max(la.minTo, Math.min(la.maxTo, to));
}

function humanAct(action) {
  const g = S.game;
  if (!g || g.toAct !== 0 || g.roundOver || g.stage === 'complete' || performance.now() < until() || S.online?.busy) return;
  const la = E.legalActions(g);
  if (action.type === 'raise') {
    let to = Math.round(Number(action.amount));
    if (!Number.isFinite(to)) to = la.minTo;
    action = { type: 'raise', amount: Math.max(la.minTo, Math.min(la.maxTo, to)) };
  }
  if (S.lesson) {
    const st = SCRIPT.steps[S.lesson.step];
    const exp = st && st.expect;
    if (exp && (exp.type !== action.type || (exp.type === 'raise' && exp.amount !== action.amount))) {
      S.lesson.msg = `这一步先按提示来：请点「${actionLabel(exp, la)}」。`;
      S.lesson.shake = Date.now();
      return render();
    }
    S.lesson.msg = st ? st.after : '';
    S.lesson.step++;
  }
  const note = { seat: 0, stage: g.stage, label: actionLabel(action, la), reasons: [], src: 'human' };
  let dec = null;
  if (!S.lesson) {
    // 复盘用：记下这一步的局面并打分（没显示过建议也照算，只在这手结束后给你看）
    const view = E.viewFor(g, 0);
    let spot = S.spot && S.adviceKey === turnKey(g) ? S.spot : null;
    if (!spot) spot = prepare(view)?.spot;
    if (spot) {
      dec = { spot, action, result: gradeStep(spot, action), view };
      S.stats.n++;
      S.stats.score += dec.result.score;
      if (!S.hand || S.hand.handNo !== g.handNo) {
        const me = g.players[0];
        S.hand = { handNo: g.handNo, start: me.chips + me.committed, decisions: [] }; // 第一次行动前只投入了盲注
      }
      S.hand.decisions.push(dec);
    }
  }
  S.notes.push(note);
  if (S.online) {
    // 先记下（服务器的新状态可能比回复先到），没发成功再撤回
    const undo = () => {
      S.notes = S.notes.filter((n) => n !== note);
      if (dec && S.hand) {
        S.hand.decisions = S.hand.decisions.filter((x) => x !== dec);
        S.stats.n--;
        S.stats.score -= dec.result.score;
      }
    };
    return onlineAct(g, action, undo);
  }
  E.applyAction(g, 0, action);
  step();
}

function onHandComplete() {
  const g = S.game;
  if (S.lesson) {
    S.lesson.done = true;
    markDone(SCRIPT.lessonId);
    return render();
  }
  if (S.practice) markDone(5);
  const decisions = S.hand && S.hand.handNo === g.handNo ? S.hand.decisions : [];
  if (S.hand && S.hand.handNo === g.handNo) {
    S.hand.net = g.players[0].chips - S.hand.start;
    S.hand.lines = logLines(E.viewFor(g, 0), nameOf).map((l) => ({ k: l.kind, t: l.text }));
    S.history.push(S.hand);
    if (S.history.length > 30) S.history.shift();
    S.hand = null;
  }
  if (!S.online) { // 联机是现金桌：输光了可以补码，没有"整局结束"
    const alive = g.players.filter((p) => p.chips > 0);
    if (g.players[0].chips <= 0) S.over = 'lose';
    else if (alive.length === 1) S.over = 'win';
    if (S.over) revealStyles(true);
  }
  recordHand(decisions);
  render();
}

// 这一手记进战绩（一局的开局信息和结果也一起存，结果只会从无到有）
function recordHand(decisions) {
  const g = S.game;
  if (!S.gmeta) S.gmeta = { id: newGameId(), t0: Date.now() };
  const hand = handRecord(g, { gameId: S.gmeta.id, decisions });
  const meta = gameMeta(g, { id: S.gmeta.id, t0: S.gmeta.t0, mode: S.online ? 'online' : S.practice ? 'practice' : 'play', result: S.over });
  statsDb.record(meta, hand).then(() => { if (S.view === 'stats') renderStats(); });
}

// ---------- 战绩页 ----------
let statsSeq = 0;
let unmountStats = null;
async function renderStats() {
  const root = $('view-stats');
  const seq = ++statsSeq;
  if (!root.firstElementChild) root.innerHTML = '<p class="st-loading">正在读取战绩……</p>';
  else root.classList.add('st-busy'); // 重新读取时保留上一次的画面，不闪
  let d;
  try {
    d = await statsDb.load();
  } catch (e) {
    d = { games: [], hands: [], where: { kind: 'browser', persistent: false }, warn: '读取战绩失败：' + ((e && e.message) || e) };
  }
  if (seq !== statsSeq) return;
  const s = summarize(d.games, d.hands);
  unmountStats?.();
  root.classList.remove('st-busy');
  const lessons = { done: LESSONS.filter((l) => S.progress[l.id]).length, total: LESSONS.length };
  const hands = d.hands.slice().sort((a, b) => a.t - b.t);
  root.innerHTML = statsHTML(s, { where: d.where, warn: d.warn, offline: d.offline, lessons }) + (s.hands ? handsTableHTML(hands) : '');
  unmountStats = s.hands ? mountCharts(root, s) : null;
}

function onStatsClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'st-go') setView('play');
  else if (t.id === 'st-clear') {
    // 页面里确认（claude.ai 的沙箱页面不允许弹 confirm 对话框）
    t.parentElement.innerHTML = '<span class="st-ask">所有战绩都会删掉，不能恢复。</span><button class="btn danger small" id="st-clear-yes">确定清空</button><button class="btn ghost small" id="st-clear-no">取消</button>';
    $('st-clear-no').focus();
  } else if (t.id === 'st-clear-no') renderStats();
  else if (t.id === 'st-clear-yes') {
    t.disabled = true;
    statsDb.clear().then(() => toast('战绩已清空'), (err) => toast('清空失败：' + ((err && err.message) || err))).then(renderStats);
  }
}

function nextHand() {
  const g = S.game;
  if (!g || g.stage !== 'complete' || S.over || S.online) return;
  S.notes = [];
  S.claudeText = '';
  E.startHand(g);
  startDealt();
}

function newGame(seats = S.settings.seats) {
  const chips = S.settings.chips;
  const players = [{ name: '玩家', kind: 'human', chips }];
  const used = {};
  const pool = MYSTERY_NAMES.slice().sort(() => Math.random() - 0.5);
  for (const { style: chosen, brain } of seats) {
    if (!chosen) continue;
    const model = brain && brain !== 'rule';
    const secret = chosen === 'random';
    const style = secret ? STYLE_KEYS[Math.floor(Math.random() * STYLE_KEYS.length)] : chosen;
    let name = model ? brainName(brain) : secret ? pool.pop() : PERSONAS[style].name;
    used[name] = (used[name] || 0) + 1;
    if (used[name] > 1) name += used[name];
    players.push({ name, kind: model ? 'llm' : 'bot', style, secret, brain: model ? brain : 'rule', chips });
  }
  if (players.length < 2) return toast('至少要选 1 位对手');
  S.off = {};
  S.slow = {};
  S.stats = { n: 0, score: 0 };
  S.history = [];
  S.hand = null;
  S.rv = null;
  S.lesson = null;
  S.practice = false;
  S.over = null;
  S.setup = false;
  S.notes = [];
  S.adviceKey = '';
  S.game = E.createGame({ players, sb: 10, bb: 20 });
  S.habits = Object.fromEntries(players.map((p, i) => [i, p.kind === 'human' ? null : makeHabit(p.style)]).filter(([, h]) => h));
  S.gmeta = { id: newGameId(), t0: Date.now() };
  E.startHand(S.game, { button: Math.floor(Math.random() * players.length) });
  setView('play');
  startDealt();
}

function startLessonHand() {
  S.over = null;
  S.setup = false;
  S.notes = [];
  S.adviceKey = '';
  S.game = E.createGame({ players: SCRIPT.players, sb: 10, bb: 20, seed: 1 });
  E.startHand(S.game, { button: SCRIPT.button, rig: SCRIPT.rig });
  S.lesson = { id: SCRIPT.lessonId, step: 0, bot: {}, msg: '', done: false };
  S.practice = false;
  setView('play');
  startDealt();
}

function startPractice() {
  S.settings.assist = 'auto';
  newGame([{ style: 'rock', brain: 'rule' }, { style: 'station', brain: 'rule' }]);
  S.practice = true;
}

function markDone(id) {
  if (S.progress[id]) return;
  S.progress[id] = true;
  store.set('progress', S.progress);
}

// ---------- 联机 ----------
// 牌局在房主的服务器上：这里只接收状态、画出来、把你的选择发过去。机器人也在服务器上出牌。
function onlineState(d) {
  const O = S.online;
  if (!O) return;
  if (d.closed || d.gone || d.left) {
    const why = d.closed === 'idle' ? '房间太久没人，已经关了' : d.closed ? '房主关闭了房间' : d.left ? '你离开了房间' : d.message || '你已经不在这个房间里了';
    return endOnline(why);
  }
  const prev = S.game;
  const g = d.game;
  O.d = d;
  O.recvAt = performance.now();
  if (!prev || prev.handNo !== g.handNo || prev.gid !== g.gid) {
    S.notes = [];
    S.claudeText = '';
  }
  S.game = g;
  if (g.stage === 'complete') {
    if (O.nextHand !== g.handNo) { O.nextHand = g.handNo; O.nextStart = O.recvAt; }
    O.nextEnd = d.next != null ? O.recvAt + d.next : 0;
    // 这手你上了桌：记进复盘和战绩（只记一次）
    if (O.doneHand !== g.handNo && g.players[0].hole.length) {
      O.doneHand = g.handNo;
      onHandComplete();
    }
  }
  render();
  if (g.toAct === 0 && !g.roundOver && g.stage !== 'complete' && g.stage !== 'idle' && !d.me.away) {
    const busy = Math.max(0, until() - performance.now()); // 发牌、翻牌的动画播完再给按钮
    if (busy > 0) schedule(() => { if (S.game && turnKey(S.game) === turnKey(g)) prepareHumanTurn(); }, busy + 30);
    else prepareHumanTurn();
  }
}

async function onlineAct(g, action, undo) {
  const O = S.online;
  O.busy = true;
  render();
  try {
    const d = await netCall('act', { code: O.code, token: O.token, hand: g.handNo, n: g.log.length, action });
    O.busy = false;
    O.conn?.take(d);
  } catch (e) {
    undo();
    O.busy = false;
    toast(e.code === 'stale' || e.code === 'not_your_turn' ? '这一步没发出去：牌局刚刚变了' : `没发出去：${e.message}`);
  }
  render();
}

// 进入房间：有口令就直接回到座位，没有就先问昵称
function enterRoom(code, token) {
  const old = savedRooms.get(code);
  S.online = { code, token: token || old?.token || null, gmeta: old?.gmeta || null, d: null, conn: null, busy: false, net: 'ok', err: '' };
  S.game = null;
  S.setup = false;
  S.over = null;
  S.lesson = null;
  S.practice = false;
  S.history = [];
  S.hand = null;
  S.stats = { n: 0, score: 0 };
  S.notes = [];
  S.adviceKey = '';
  try { history.replaceState(null, '', location.pathname + '?room=' + code); } catch { /* 沙箱页面 */ }
  setView('play');
  if (S.online.token) joinRoom();
}

async function joinRoom() {
  const O = S.online;
  if (!O || O.busy) return;
  const name = (S.settings.room.name || '').trim();
  if (!O.token && !name) { O.err = '先起个昵称'; return render(); }
  O.busy = true;
  O.err = '';
  render();
  try {
    const r = await netCall('join', { code: O.code, token: O.token, name });
    if (S.online !== O) return;
    O.token = r.token;
    if (!O.gmeta) O.gmeta = { id: newGameId(), t0: Date.now() };
    S.gmeta = O.gmeta; // 战绩：同一个房间算一局，刷新页面也接着记
    savedRooms.set(O.code, { token: O.token, gmeta: O.gmeta });
    O.conn = connect({ code: O.code, token: O.token }, {
      onState: onlineState,
      onStatus: (st) => { if (S.online === O) { O.net = st; renderActions(); } },
    });
  } catch (e) {
    if (S.online !== O) return;
    if (O.token) { O.token = null; savedRooms.drop(O.code); } // 口令失效（被清出座位）：重新起名加入
    O.err = e.message;
  }
  O.busy = false;
  render();
}

function endOnline(msg) {
  const O = S.online;
  if (!O) return;
  O.conn?.stop();
  savedRooms.drop(O.code);
  S.online = null;
  S.game = null;
  S.setup = false;
  S.gmeta = null;
  try { history.replaceState(null, '', location.pathname); } catch { /* 沙箱页面 */ }
  if (msg) toast(msg);
  render();
}

async function createRoom() {
  const c = S.settings.room;
  if (!c.seats.includes('friend')) return toast('至少给朋友留一个座位');
  store.set('settings', S.settings);
  const btn = $('on-create');
  if (btn) btn.disabled = true;
  try {
    const r = await netCall('create', { name: c.name, seats: c.seats.filter(Boolean), chips: c.chips, turn: c.turn, assist: c.assist });
    enterRoom(r.code, r.token);
  } catch (e) {
    toast('开房失败：' + e.message);
    if (btn) btn.disabled = false;
  }
}

async function roomCmd(op) {
  const O = S.online;
  if (!O || O.busy) return;
  O.busy = true;
  render();
  try {
    const d = await netCall(op, { code: O.code, token: O.token });
    O.busy = false;
    if (op === 'leave' || op === 'close') return endOnline(op === 'close' ? '房间已关闭' : '你离开了房间');
    O.conn?.take(d);
  } catch (e) {
    O.busy = false;
    toast(e.message);
  }
  render();
}

// 右边的房间面板：房间号、邀请地址、谁在桌上
function renderRoom() {
  const el = $('room');
  const O = S.online;
  el.hidden = !O || !O.d;
  $('btn-setup').hidden = !!O;
  if (el.hidden) return;
  const d = O.d;
  const inv = d.invite;
  const here = location.origin + location.pathname + '?room=' + d.code;
  // 复制按钮：只有安全上下文（localhost、https）里浏览器才给剪贴板；局域网 http 地址上就让人手动选中复制
  const copyable = window.isSecureContext && !!navigator.clipboard;
  const linkBox = (u) => `<div class="room-linkrow"><input class="room-link" readonly value="${esc(u)}" aria-label="邀请地址">${copyable ? `<button class="btn ghost small" data-copy="${esc(u)}">复制</button>` : ''}</div>`;
  let invite;
  if (!d.me.host) invite = `<p class="muted small">把这个地址发给别的朋友，他们也能坐进空位：</p>${linkBox(here)}`;
  else if (inv && inv.open) {
    invite = `<p class="muted small">同一个 Wi-Fi 的朋友，用手机或电脑打开：</p>${(inv.urls.length ? inv.urls : [here]).map(linkBox).join('')}
      <details class="room-more"><summary>朋友不在同一个网络？</summary><p class="muted small">在这台电脑上另开一个终端，运行 <code>cloudflared tunnel --url http://localhost:${inv.port}</code>，把它给出的 <code>https://….trycloudflare.com</code> 地址后面加上 <code>/?room=${esc(d.code)}</code> 发给朋友。不用注册；关掉那个终端，外面就连不进来了。详见 README。</p></details>`;
  } else invite = `<p class="muted small">现在的服务器只接受这台电脑。要让朋友连进来，关掉它，用 <code>npm run host</code> 重新启动，再开一个房间。</p>`;
  const rows = d.seats
    .map((x, i) => {
      if (x.kind === 'open') return `<li class="off"><span>空位</span><span></span><span class="muted">等人加入</span></li>`;
      const p = S.game.players[i];
      const st = x.kind === 'bot' ? '机器人' : i === 0 ? (x.host ? '房主' : '') : friendTag(x);
      const net = x.net ? `<b class="${x.net > 0 ? 'up' : 'down'}">${x.net > 0 ? '+' : ''}${fmt(x.net)}</b>` : '<b>0</b>';
      return `<li class="${x.kind === 'human' && (!x.online || x.away) ? 'off' : ''}"><span>${esc(i === 0 ? '你' : x.name)}</span><span class="num">${fmt(p.chips)} · ${net}</span><span class="muted">${esc(st)}</span></li>`;
    })
    .join('');
  const confirm = O.confirm;
  const quit = d.me.host
    ? confirm ? '<span class="st-ask">所有人都会被请出房间。</span><button class="btn danger small" id="on-close-yes">确定关闭</button><button class="btn ghost small" id="on-quit-no">取消</button>' : '<button class="btn ghost small" id="on-close">关闭房间</button>'
    : confirm ? '<span class="st-ask">这手还没打完的话，由服务器替你弃牌。</span><button class="btn danger small" id="on-leave-yes">确定离开</button><button class="btn ghost small" id="on-quit-no">取消</button>' : '<button class="btn ghost small" id="on-leave">离开房间</button>';
  el.innerHTML = `<header><h2>房间 <span class="room-code">${esc(d.code)}</span></h2><span class="muted small">盲注 ${d.settings.sb}/${d.settings.bb} · 限时 ${d.settings.turn} 秒${d.settings.assist ? '' : ' · 不开助手'}</span></header>
    ${invite}
    <ul class="room-list" aria-label="桌上的人（筹码 · 输赢）">${rows}</ul>
    <div class="room-tools">${quit}</div>`;
}

// ---------- 渲染：牌桌 ----------
const LAYOUT = {
  wide: {
    seat: [[50, 90], [9, 66], [17, 14], [50, 5], [83, 14], [91, 66]],
    bet: [[50, 69], [25, 60], [30, 33], [50, 25], [70, 33], [75, 60]],
    dealer: [[61, 78], [19, 50], [27, 25], [39, 17], [73, 25], [81, 50]],
  },
  tall: { // 窄屏：下注额放进座位信息里，不浮在桌面上
    seat: [[50, 91], [15, 72], [15, 22], [50, 6], [85, 22], [85, 72]],
    bet: null,
    dealer: [[67, 84], [30, 64], [30, 12], [64, 4], [70, 12], [70, 64]],
  },
};
const SLOT_SETS = { 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 5], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5] };
const narrow = window.matchMedia('(max-width:640px)');
narrow.addEventListener?.('change', () => { fx().clear(); render(); }); // 换了布局，正在飞的筹码位置已经不对

function lastStreetAction(g, seat) {
  for (let i = g.log.length - 1; i >= 0; i--) {
    const e = g.log[i];
    if (e.t === 'street') return null;
    if (e.t === 'act' && e.seat === seat) return actionLabel({ type: e.a === 'bet' ? 'raise' : e.a, amount: e.to }, { isBet: e.a === 'bet', callAmount: e.amount, callIsAllIn: e.allIn, maxTo: e.allIn ? e.to : -1 });
    if (e.t === 'blind' && e.seat === seat) return e.kind === 'sb' ? '小盲' : '大盲';
  }
  return null;
}

const chipColor = (v) => (v >= 500 ? '#1b1416' : v >= 100 ? '#2e4d6b' : v >= 25 ? '#c8213a' : '#e8e0d0');

// ---------- 动效：发牌、下注、收进底池、赢家收钱 ----------
const DEAL_GAP = 85, DEAL_MS = 420, FLIP_MS = 450, FLY_MS = 420, POP_MS = 800, BET_IN_MS = 350;
// 公共牌：从桌子中间背面朝上滑到位（BOARD_SLIDE），再翻开（FLIP_MS）；几张之间隔 BOARD_GAP；翻开后亮一下（GLOW_MS）
const BOARD_SLIDE = 400, BOARD_MS = BOARD_SLIDE + FLIP_MS, BOARD_GAP = 250, GLOW_MS = 1200;
const until = () => Math.max(F.dealEnd, F.busyUntil); // 牌还没发完、没翻开之前，谁都不行动
// 动画开始的时刻换成 CSS 变量里的 animation-delay：还没开始是正数，已经开始是负数（重绘时接着播）
const at = (name, start) => `${name}:${Math.round(start - performance.now())}ms;`;
let fxObj = null;
const fx = () => fxObj || (fxObj = makeFx($('table'), $('fx')));
// 音效：只在牌桌看得见时响（切到教程页、切走标签页都不响）
const snd = makeSound({ audible: () => $('table').offsetWidth > 0 });
// 战绩：本地服务器的 SQLite / claude.ai 的数据库 / 这个浏览器，见 js/stats/store.js
const statsDb = makeStatsStore();
const SND_ICON = (on) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>${on ? '<path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' : '<path d="M16.5 9.5l5 5m0-5l-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'}</svg>`;
function renderSoundBtn() {
  const b = $('snd');
  if (!b) return;
  const on = S.settings.sound !== false;
  b.innerHTML = SND_ICON(on);
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? '音效：开（M 关闭）' : '音效：关（M 打开）';
  b.setAttribute('aria-label', on ? '音效已打开，点一下关闭' : '音效已关闭，点一下打开');
}
function toggleSound() {
  S.settings.sound = S.settings.sound === false;
  snd.setOn(S.settings.sound);
  store.set('settings', S.settings);
  renderSoundBtn();
  toast(S.settings.sound ? '音效已打开' : '音效已关闭');
}
// 每手的动效状态：已处理的记录条数、上一帧各家的下注、发牌顺序和开始时间、公共牌出现时间、文字跳动时间
const F = { game: null, hand: -1, logN: 0, bets: [], order: [], dealAt: -1e9, dealMs: 0, peekAt: null, showAt: null, boardAt: [], boardBase: null, marks: {}, busyUntil: 0, dealEnd: 0, wake: 0 };
// 动画还在进行就返回 [类名, 样式]。用负的 animation-delay：中途重绘时动画从当前进度接着播，不会重播
function live(start, dur, cls, extra = '') {
  const el = performance.now() - (start ?? -1e9);
  return el < dur ? [' ' + cls, `${extra}animation-delay:${Math.round(-el)}ms`] : ['', ''];
}

// 开局：先发牌，发完再开始行动（关闭动效时不等）
function startDealt() {
  render();
  if (F.dealMs > 0) schedule(step, F.dealMs);
  else step();
}

// 读出这次重绘之前新增的牌局记录，安排筹码飞行和文字跳动
function playEvents(g, L, slots) {
  const now = performance.now();
  const gk = g.gid || g; // 联机时每次更新都是新对象：按房间认
  if (F.game !== gk || F.hand !== g.handNo) {
    const fresh = g.board.length === 0 && g.log.every((e) => e.t === 'blind');
    const n = g.players.length;
    fx().clear(); // 上一手没飞完的筹码
    F.game = gk;
    F.hand = g.handNo;
    F.boardAt = fresh ? [] : g.board.map(() => -1e9); // 中途接上的一手（比如重新打开页面）：已经在桌上的公共牌不再重发一遍
    F.boardBase = null;
    F.marks = {};
    F.logN = fresh ? 0 : g.log.length;
    F.bets = g.players.map(() => 0);
    F.order = [];
    for (let k = 1; k <= n; k++) { const i = (g.button + k) % n; if (g.players[i].hole.length) F.order.push(i); }
    const on = fresh && fx().on();
    F.dealAt = on ? now + 150 : -1e9;
    F.dealMs = on ? 150 + (2 * F.order.length - 1) * DEAL_GAP + DEAL_MS : 0;
    // 你的两张牌背面朝上发到面前，第二张到了就翻开看
    const j0 = F.order.indexOf(0);
    F.peekAt = on && j0 >= 0 ? now + 150 + (F.order.length + j0) * DEAL_GAP + DEAL_MS + 60 : null;
    if (F.peekAt != null) F.dealMs = Math.max(F.dealMs, F.peekAt + 80 + FLIP_MS - now);
    F.showAt = null;
    F.busyUntil = 0;
    F.dealEnd = now + F.dealMs - 30; // 比 step 的定时早一点结束，免得按钮晚一帧出现
    snd.cancel();
    if (on) for (let c = 0; c < 2 * F.order.length; c++) snd.play('deal', { at: F.dealAt + c * DEAL_GAP, vol: 0.6 });
    else if (fresh) snd.play('deal');
    if (F.peekAt != null) snd.play('flip', { at: F.peekAt + FLIP_MS / 2, vol: 0.45 });
  }
  const events = g.log.slice(F.logN);
  F.logN = g.log.length;
  const prev = F.bets;
  F.bets = g.players.map((p) => p.bet);
  if (events.length > 8) return; // 切回牌桌时积压了很多步：直接显示结果，不补播（关掉动画时筹码不飞，声音照样响）
  const f = fx();
  const seatPt = (i) => f.pct(L.seat[slots[i]]);
  const potPt = f.pt($('pot'));
  const betPt = (i) => {
    if (L.bet) return f.pct(L.bet[slots[i]]);
    const a = seatPt(i);
    return { x: a.x + (potPt.x - a.x) * 0.45, y: a.y + (potPt.y - a.y) * 0.45 };
  };
  let t = 0;
  let collected = false;
  const collect = () => {
    if (collected) return;
    collected = true;
    let any = false;
    prev.forEach((b, i) => { if (b > 0) { any = true; f.fly(betPt(i), potPt, { color: chipColor(b), n: 2 }); } });
    if (any) { f.bump($('pot'), FLY_MS - 60); snd.play('rake', { at: now + FLY_MS - 120, vol: 0.8 }); t = FLY_MS - 80; }
  };
  for (const e of events) {
    if (e.t === 'blind' || (e.t === 'act' && (e.a === 'call' || e.a === 'bet' || e.a === 'raise'))) {
      const amt = e.t === 'act' && e.a !== 'call' ? e.to : e.amount;
      f.fly(seatPt(e.seat), betPt(e.seat), { delay: t, color: chipColor(amt), n: e.t === 'blind' ? 1 : e.allIn ? 4 : 2, fade: !L.bet });
      F.marks['pop' + e.seat] = now + t;
      F.marks['bet' + e.seat] = now + t + FLY_MS * 0.7;
      snd.play(e.t === 'act' && e.allIn ? 'chips' : 'chip', { at: now + t + FLY_MS * 0.7, vol: e.t === 'blind' ? 0.6 : 0.9 });
    } else if (e.t === 'act') {
      F.marks['pop' + e.seat] = now + t;
      snd.play(e.a === 'check' ? 'knock' : 'fold', { at: now + t });
    } else if (e.t === 'street') {
      collect();
      F.boardBase = now + t;
    } else if (e.t === 'win') {
      collect();
      // 摊牌：先把要亮的牌翻开，再把底池推给赢家
      if (e.showdown && F.showAt == null) {
        F.showAt = now + t;
        g.players.forEach((p, i) => { if (i && p.shown && !p.folded) snd.play('flip', { at: F.showAt + FLIP_MS / 2 + i * 40, vol: 0.7 }); });
        t += FLIP_MS + 300;
      }
      f.fly(potPt, seatPt(e.seat), { delay: t + 120, color: chipColor(e.amount), n: 4, dur: 520 });
      snd.play('rake', { at: now + t + 120 + 300 });
      F.marks['pop' + e.seat] = now + t + 120 + 520;
    }
  }
}

function renderTable() {
  const g = S.game;
  const L = narrow.matches ? LAYOUT.tall : LAYOUT.wide;
  const seatsEl = $('seats');
  if (!g) {
    seatsEl.innerHTML = '';
    $('board').innerHTML = [0, 1, 2, 3, 4].map(() => cardHtml(undefined)).join('');
    $('pot').textContent = '';
    $('table-msg').textContent = '';
    return;
  }
  const slots = SLOT_SETS[g.players.length];
  const done = g.stage === 'complete';
  const won = (done && g.results && g.results.won) || {};
  const showdown = done && g.results && g.results.showdown;
  playEvents(g, L, slots);
  const now = performance.now();
  const dealing = now - F.dealAt < (2 * F.order.length) * DEAL_GAP + DEAL_MS;
  const deck = dealing ? fx().pt($('pot')) : null;
  // 新出现的公共牌排好发出时刻（要在算“等多久”之前）
  let nNew = 0;
  for (let k = 0; k < g.board.length; k++) {
    if (F.boardAt[k] == null) {
      const anim = fx().on();
      F.boardAt[k] = anim ? (F.boardBase ?? now) + 150 + nNew * BOARD_GAP : -1e9;
      F.busyUntil = Math.max(F.busyUntil, F.boardAt[k] + BOARD_MS);
      if (anim) {
        snd.play('deal', { at: F.boardAt[k], vol: 0.7 });
        snd.play('flip', { at: F.boardAt[k] + BOARD_SLIDE + FLIP_MS / 2 });
      } else snd.play('flip', { at: now + nNew * 90 });
      nNew++;
    }
  }
  F.boardBase = null;
  // 牌还在发、在翻：先不亮“轮到谁”的框，发完再重画一次把框亮出来
  const wait = done ? 0 : until() - now;
  clearTimeout(F.wake);
  if (wait > 0) F.wake = setTimeout(render, wait + 20);
  let html = '';
  const seatInfo = S.online?.d?.seats || []; // 联机：谁在线、谁暂离、哪个是空位
  g.players.forEach((p, i) => {
    const slot = slots[i];
    const [x, y] = L.seat[slot];
    const me = i === 0;
    const info = seatInfo[i];
    if (info && info.kind === 'open') {
      html += `<div class="seat out open${x >= 35 && x <= 65 ? ' mid' : ''}${x < 30 ? ' sl' : ''}${x > 70 ? ' sr' : ''}" style="left:${x}%;top:${y}%"><div class="hole"></div>
        <div class="plate"><div class="avatar empty"></div><div class="info"><b>空位</b><span>可加入</span></div></div></div>`;
      return;
    }
    const turn = !done && g.toAct === i && !g.roundOver && wait <= 0;
    if (turn && me && F.turnKey !== g.handNo + ':' + g.log.length) { F.turnKey = g.handNo + ':' + g.log.length; snd.play('turn'); }
    const cls = ['seat', me && 'me', x >= 35 && x <= 65 && 'mid', x < 30 && 'sl', x > 70 && 'sr', turn && 'turn', p.folded && 'folded', p.out && 'out', won[i] && 'winner'].filter(Boolean).join(' ');
    let cards = '';
    if (!p.out && p.hole.length) {
      const visible = me || (done && p.shown);
      const best = showdown && p.shown && p.best5 ? new Set(p.best5) : null;
      const j = F.order.indexOf(i);
      const sp = deck && j >= 0 ? fx().pct([x, y]) : null;
      // 翻开的时刻：你自己的牌是发完看牌时，别人的牌是摊牌时
      const flipAt = me ? F.peekAt : done && p.shown ? F.showAt : null;
      cards = p.hole
        .map((c, ci) => {
          let cls = '', st = '';
          const t0 = F.dealAt + (ci * F.order.length + j) * DEAL_GAP;
          if (sp && now - t0 < DEAL_MS) { cls += ' dealt'; st += `--dx:${Math.round(deck.x - sp.x)}px;--dy:${Math.round(deck.y - sp.y + 34)}px;` + at('--dd', t0); }
          const ft = flipAt == null ? null : flipAt + ci * 80;
          if (visible && ft != null && now - ft < FLIP_MS) { cls += ' flipin'; st += at('--fd', ft); }
          return cardHtml(visible ? c : null, (me ? '' : 'sm') + (best ? (best.has(c) ? ' best' : ' dim') : '') + cls, st);
        })
        .join('');
    }
    let status = '';
    let scls = '';
    if (p.out && info && p.chips > 0) status = '下一手上桌';
    else if (p.out && info) status = info.pending ? '下一手上桌' : '没有筹码';
    else if (p.out) status = '离桌';
    else if (won[i]) { status = `赢 ${fmt(won[i])}`; scls = 'win'; }
    else if (done && p.shown && p.handName) status = p.handName;
    else if (turn && S.thinking === i) { status = `${brainName(p.brain)} 思考中…`; scls = 'think'; }
    else if (turn) { status = me ? '轮到你' : '思考中…'; scls = 'think'; }
    else if (p.folded) status = '弃牌';
    else if (p.allIn) status = '全下';
    else status = lastStreetAction(g, i) || '';
    const hand = done && won[i] && p.shown && p.handName ? p.handName : '';
    const pop = live(F.marks['pop' + i], POP_MS, 'pop');
    const betIn = live(F.marks['bet' + i], BET_IN_MS, 'in');
    html += `<div class="${cls}" style="left:${x}%;top:${y}%${turn ? ';--tp:' + Math.round(-(now % 1600)) + 'ms' : ''}">
      <div class="hole">${cards}</div>
      <div class="plate"><div class="avatar">${avatarOf(p)}</div>
        <div class="info"><b>${esc(me ? '你' : p.name)}</b><span>${fmt(p.chips)}</span></div></div>
      ${me ? '' : `<div class="tag${info && info.kind === 'human' && (!info.online || info.away || info.leaving) ? ' off' : ''}">${esc(info && info.kind === 'human' ? friendTag(info) : styleName(p))}</div>`}
      <div class="status ${scls}${pop[0]}"${pop[1] ? ` style="${pop[1]}"` : ''}>${esc(status)}${hand ? `<span class="hn">${esc(hand)}</span>` : ''}</div>${!L.bet && p.bet > 0 ? `<div class="seat-bet${betIn[0]}"${betIn[1] ? ` style="${betIn[1]}"` : ''}><span class="chip" style="--c:${chipColor(p.bet)}"></span>${fmt(p.bet)}</div>` : ''}</div>`;
    if (L.bet && p.bet > 0) {
      const [bx, by] = L.bet[slot];
      html += `<div class="bet${betIn[0]}" style="left:${bx}%;top:${by}%;${betIn[1]}"><span class="chip" style="--c:${chipColor(p.bet)}"></span>${fmt(p.bet)}</div>`;
    }
  });
  if (g.button >= 0) {
    const [dx, dy] = L.dealer[slots[g.button]];
    html += `<div class="dealer" style="left:${dx}%;top:${dy}%" title="庄家按钮">D</div>`;
  }
  seatsEl.innerHTML = html;

  const bestBoard = showdown ? new Set(Object.keys(won).flatMap((s) => g.players[s].best5 || [])) : null;
  // 牌从底池那里（桌子中间）发出：量出每个空位离那里多远
  const boardEl = $('board');
  const fromPot = (k) => {
    const tr = $('table').getBoundingClientRect(), br = boardEl.getBoundingClientRect();
    const w = boardEl.children[0]?.offsetWidth || 58;
    const gap = (br.width - 5 * w) / 4;
    const pot = fx().pt($('pot'));
    return `--fx:${Math.round(pot.x - (br.left - tr.left + k * (w + gap) + w / 2))}px;--fy:${Math.round(pot.y - (br.top - tr.top + br.height / 2))}px;`;
  };
  boardEl.innerHTML = [0, 1, 2, 3, 4]
    .map((k) => {
      if (k >= g.board.length) return cardHtml(undefined, 'lg');
      const anim = now - F.boardAt[k] < BOARD_MS + GLOW_MS;
      const card = cardHtml(g.board[k], 'lg' + (anim ? ' deal' : '') + (bestBoard ? (bestBoard.has(g.board[k]) ? ' best' : ' dim') : ''), anim ? fromPot(k) + at('--d', F.boardAt[k]) : '');
      // 发牌途中牌放在空位框里：牌还没到，空位照样看得见
      return anim ? `<div class="card slot lg">${card}</div>` : card;
    })
    .join('');
  const pot = E.totalPot(g) - g.players.reduce((a, p) => a + p.bet, 0);
  $('pot').textContent = done || g.stage === 'idle' ? '' : `底池 ${fmt(E.totalPot(g))}${pot !== E.totalPot(g) && pot > 0 ? `（已收 ${fmt(pot)}）` : ''}`;
  let msg = '';
  if (done && g.results) {
    const wins = Object.entries(g.results.won);
    // 不止一个人赢钱（平分或边池）时不重复牌型名：座位下面和操作区都写了，桌上写全会盖住别人的牌
    msg = wins
      .map(([s, amt]) => `${nameOf(+s)} 赢得 ${fmt(amt)}${wins.length === 1 && g.results.showdown && g.players[s].handName ? ' · ' + g.players[s].handName : ''}`)
      .join('；');
    if (g.results.pots.length > 1) msg += `（含 ${g.results.pots.length - 1} 个边池）`;
    if (!g.results.showdown) msg += '，其他人都弃牌了';
  } else if (S.thinking >= 0) msg = `${g.players[S.thinking].name} 正在想……`;
  else if (g.stage === 'idle' && S.online) msg = `房间 ${S.online.code} · ${S.online.d?.me.host ? '人齐了就点「开始打牌」' : '等房主开始'}`;
  $('table-msg').textContent = msg;
}

const friendTag = (info) => (info.leaving ? '要走了' : !info.online ? '断线了' : info.away ? '暂离' : info.host ? '朋友 · 房主' : '朋友');

// ---------- 渲染：操作区 ----------
function renderActions() {
  const el = $('actions');
  const g = S.game;
  el.classList.toggle('busy', !!S.online?.busy);
  if (S.online && onlineActions(el)) return;
  if (!g) {
    el.innerHTML = `<div class="note">选好对手后点「开始对局」。不熟悉规则的话，先去「新手教程」。</div>`;
    return;
  }
  if (S.over) {
    const sec = g.players.filter((p) => p.secret);
    const why = showdownNotes(g, nameOf, 0);
    el.innerHTML = `<div class="note">${S.over === 'win' ? '你赢下了整张桌子的筹码！' : '你的筹码输光了。'}${why.length ? `<span class="why">${why.map(esc).join('<br>')}</span>` : ''}${sec.length ? `<br><span class="muted">对手类型：${sec.map((p) => `${esc(p.name)} = ${STYLES[p.style].name}`).join('，')}</span>` : ''}</div>
      ${S.history.length ? '<button class="btn primary" data-rvopen="all">整局复盘</button>' : ''}<button class="btn ${S.history.length ? 'ghost' : 'primary'}" id="a-again">${sec.length ? '同样设置再来一局（重新随机）' : '同样的对手再来一局'}</button><button class="btn ghost" id="a-setup">换对手</button>`;
    return;
  }
  if (g.stage === 'complete') {
    if (S.lesson) {
      el.innerHTML = `<div class="note">这一课完成了。</div><button class="btn primary" id="a-next-lesson">下一课</button><button class="btn ghost" id="a-replay">再练一次</button>`;
      return;
    }
    const delta = g.results?.won?.[0] || 0;
    const mine = S.history[S.history.length - 1]?.handNo === g.handNo;
    const why = showdownNotes(g, nameOf, 0);
    el.innerHTML = `<div class="note">${delta ? `你赢了 ${fmt(delta)}。` : '这手结束了。'}${mine ? '看看你每一步打得怎么样，也看看机器人是怎么想的。' : '看看右边的牌局记录，复盘一下机器人的想法。'}${why.length ? `<span class="why">${why.map(esc).join('<br>')}</span>` : ''}</div>
      <button class="btn primary" id="a-next">下一手（N）</button>${mine ? '<button class="btn ghost" data-rvopen="hand">复盘这手</button>' : ''}`;
    return;
  }
  const p = g.players[g.toAct];
  const dealing = performance.now() < until(); // 牌还在发或在翻：先不给按钮，翻开了再按这一步准备好加注额
  if (dealing || g.roundOver || !p || p.kind !== 'human') {
    const who = dealing || g.roundOver ? '发牌中…' : `等待 ${p.name} 行动…`;
    // 模型思考的倒计时条：和动画一样用负的 animation-delay，重画时从当前进度接着走
    const limit = S.thinking >= 0 && S.thinkAt ? `<span class="limit">最多等 ${LIMIT_S} 秒，到时这一步由规则代打<span class="tbar"><i style="animation-duration:${THINK_LIMIT_MS}ms;animation-delay:-${Math.round(performance.now() - S.thinkAt)}ms"></i></span></span>` : '';
    el.innerHTML = `<div class="note">${esc(who)}${limit}</div>${S.thinking >= 0 ? `<button class="btn ghost" id="a-skip">跳过 ${esc(g.players[S.thinking].name)}，改用规则</button>` : ''}`;
    return;
  }
  const la = E.legalActions(g);
  const rec = S.advice && S.settings.assist !== 'off' && !S.lesson ? S.advice.action.type : null;
  const exp = S.lesson ? SCRIPT.steps[S.lesson.step]?.expect?.type : null;
  const mark = (t) => ((rec === t || exp === t) ? ' rec' : '');
  let h = S.online ? `<div class="note turn-note">${turnBar(la.canCheck ? '过牌' : '弃牌')}</div>` : '';
  // 窄屏时助手面板在下面看不到：在按钮上方放一行精简建议
  if (rec) {
    const a = S.advice;
    const need = a.need ?? a.potOdds;
    const facts = [a.equity != null ? `胜率约 ${pct(a.equity)}` : '', need > 0 ? `需要 ${pct(need)}` : ''].filter(Boolean).join('，');
    h += `<div class="mini-adv">助手：<b>${esc(a.label)}</b>${facts ? ` · ${facts}` : ''} <button class="linkish" id="a-why">看理由</button></div>`;
  }
  if (la.canCall) h += `<button class="btn fold${mark('fold')}" id="a-fold">弃牌（F）</button>`;
  h += la.canCheck
    ? `<button class="btn call${mark('check')}" id="a-check">过牌（C）</button>`
    : `<button class="btn call${mark('call')}" id="a-call">跟注 ${fmt(la.callAmount)}${la.callIsAllIn ? '·全下' : ''}（C）</button>`;
  if (la.canRaise) {
    const to = Math.max(la.minTo, Math.min(la.maxTo, S.raiseTo || la.minTo));
    const word = to === la.maxTo ? '全下' : la.isBet ? '下注' : '加注到';
    h += `<div class="raisebox">
      <div class="presets">${[['最小', 'min'], ['½池', 0.5], ['⅔池', 0.667], ['1 池', 1], ['全下', 'max']].map(([t, v]) => `<button data-preset="${v}">${t}</button>`).join('')}</div>
      <input type="range" id="a-range" min="${la.minTo}" max="${la.maxTo}" step="${Math.max(1, g.bb / 2)}" value="${to}" aria-label="加注金额">
      <input type="number" id="a-amt" min="${la.minTo}" max="${la.maxTo}" value="${to}" aria-label="加注到多少">
      <button class="btn raise${mark('raise')}" id="a-raise">${word} <span id="a-raise-v">${fmt(to)}</span>（R）</button></div>`;
  }
  el.innerHTML = h;
}

// 联机时轮到谁的倒计时条：服务器给的是"还剩多少毫秒"，按收到的时刻换算，和电脑时钟差多少无关
function turnBar(auto) {
  const O = S.online;
  const t = O?.d?.turn;
  if (!t) return '';
  const el = performance.now() - O.recvAt;
  const left = t.left - el;
  if (left <= 0 || !t.total) return '';
  const who = t.seat === 0 ? `限时 ${Math.round(t.total / 1000)} 秒，到时自动${auto}` : `限时 ${Math.round(t.total / 1000)} 秒`;
  return `<span class="limit">${who}<span class="tbar"><i style="animation-duration:${t.total}ms;animation-delay:${Math.round(left - t.total)}ms"></i></span></span>`;
}

// 联机时操作区除了"轮到你出牌"以外的各种情况；返回 false 表示轮到你了，照常画按钮
function onlineActions(el) {
  const O = S.online;
  const d = O.d;
  const g = S.game;
  if (!d || !g) {
    el.innerHTML = `<div class="note">${O.token ? '正在连接房间……' : '起个昵称，坐下就能开始。'}</div>`;
    return true;
  }
  const me = g.players[0];
  const broke = me.chips <= 0 && !d.me.pending && (me.out || g.stage === 'complete' || g.stage === 'idle');
  const rebuy = broke ? `<button class="btn primary" id="on-rebuy">补码 ${fmt(d.settings.chips)}</button>` : '';
  const conn = O.net === 'retry' ? '<span class="limit">和房主的连接断了，正在重连……</span>' : '';
  if (d.phase === 'lobby') {
    const n = d.seats.filter((x) => x.kind !== 'open').length;
    el.innerHTML = `<div class="note">${d.me.host ? `现在 ${n} 人在座（含机器人）。朋友进来后点「开始打牌」；空着的座位之后也能有人加入。` : '已经坐下了，等房主开始。'}${conn}</div>${d.me.host ? `<button class="btn primary" id="on-start"${n < 2 ? ' disabled' : ''}>开始打牌</button>` : ''}`;
    return true;
  }
  if (d.waiting) {
    el.innerHTML = `<div class="note">${d.waiting === 'offline' ? '桌上的真人都断线了，有人回来就接着发牌。' : broke ? '你的筹码输光了。补码后接着打。' : '有筹码的真人不够，等有人补码或加入……'}${conn}</div>${rebuy}`;
    return true;
  }
  if (d.me.away) {
    el.innerHTML = `<div class="note">你连续两次超时，被标成暂离：轮到你时会自动过牌或弃牌。${conn}</div><button class="btn primary" id="on-back">我回来了</button>`;
    return true;
  }
  if (g.stage === 'complete') {
    const delta = g.results?.won?.[0] || 0;
    const mine = S.history[S.history.length - 1]?.handNo === g.handNo;
    const why = showdownNotes(g, nameOf, 0);
    // 进度条按这手第一次收到"结束"时算起，中途有别的更新（有人补码）也不会跳回满格
    const now = performance.now();
    const bar = O.nextEnd > now ? `<span class="limit">下一手马上开始<span class="tbar"><i style="animation-duration:${Math.round(O.nextEnd - O.nextStart)}ms;animation-delay:${Math.round(O.nextStart - now)}ms"></i></span></span>` : '';
    el.innerHTML = `<div class="note">${delta ? `你赢了 ${fmt(delta)}。` : '这手结束了。'}${broke ? '你的筹码输光了，补码后下一手接着打。' : ''}${why.length ? `<span class="why">${why.map(esc).join('<br>')}</span>` : ''}${bar}${conn}</div>
      ${rebuy}${mine ? '<button class="btn ghost" data-rvopen="hand">复盘这手</button>' : ''}`;
    return true;
  }
  const dealing = performance.now() < until();
  if (me.out || dealing || g.roundOver || g.toAct !== 0) {
    const p = g.players[g.toAct];
    const who = me.out ? (d.me.pending ? '补码已登记，下一手上桌。' : '你这手没有上桌。') : dealing || g.roundOver || !p ? '发牌中…' : `等待 ${p.name} 行动…`;
    const bar = !me.out && !dealing && !g.roundOver && d.turn && d.turn.seat !== 0 ? turnBar() : '';
    el.innerHTML = `<div class="note">${esc(who)}${bar}${conn}</div>${me.out ? rebuy : ''}`;
    return true;
  }
  return false;
}

function presetAmount(v) {
  const la = E.legalActions(S.game);
  if (v === 'min') return la.minTo;
  if (v === 'max') return la.maxTo;
  const frac = Number(v);
  const raw = la.isBet ? la.pot * frac : la.currentBet + (la.pot + la.toCall) * frac;
  const unit = Math.max(1, S.game.bb / 2);
  return Math.max(la.minTo, Math.min(la.maxTo, Math.round(raw / unit) * unit));
}

function setRaise(v) {
  const la = E.legalActions(S.game);
  if (!la || !la.canRaise) return;
  let to = Math.round(Number(v));
  if (!Number.isFinite(to)) return;
  if (to > la.maxTo - Math.max(1, S.game.bb / 4)) to = la.maxTo;
  S.raiseTo = Math.max(la.minTo, Math.min(la.maxTo, to));
  const r = $('a-range'), n = $('a-amt'), lab = $('a-raise-v');
  if (r) r.value = S.raiseTo;
  if (n && document.activeElement !== n) n.value = S.raiseTo;
  if (lab) {
    lab.textContent = fmt(S.raiseTo);
    lab.parentElement.firstChild.textContent = (S.raiseTo === la.maxTo ? '全下' : la.isBet ? '下注' : '加注到') + ' ';
  }
}

// ---------- 渲染：助手 / 教练 ----------
const NEED_WHY = {
  position: '翻前按位置估计了翻后能兑现多少胜率',
  implied: '听牌补中后还能多赢一些（隐含赔率）',
  short: '你的筹码不够跟满，只能赢到你够得着的那部分底池',
};
const pct = (x) => Math.round(x * 100) + '%';
function renderAssist() {
  const el = $('assist');
  if (S.lesson) {
    const g = S.game;
    let text;
    if (S.lesson.done) text = SCRIPT.outro;
    else if (g.toAct === 0 && !g.roundOver) text = (S.lesson.msg && S.lesson.msg.startsWith('这一步先') ? S.lesson.msg + '\n\n' : '') + SCRIPT.steps[S.lesson.step].text;
    else text = S.lesson.msg || SCRIPT.intro;
    el.className = 'card-panel coach' + (S.lesson.shake && Date.now() - S.lesson.shake < 500 ? ' shake' : '');
    el.innerHTML = `<header><h2>教练</h2><span class="muted">第 ${SCRIPT.lessonId} 课 · 一手牌怎么打</span></header><div class="say-big">${esc(text)}</div>`;
    return;
  }
  el.className = 'card-panel';
  const mode = S.settings.assist;
  let body = '';
  const g = S.game;
  const myTurn = g && g.stage !== 'complete' && g.toAct === 0 && !g.roundOver;
  if (!assistAllowed()) body = `<p class="muted">房主没有开助手：轮到你时不给建议。每手结束后照样可以复盘。</p>`;
  else if (mode === 'off') body = `<p class="muted">助手已关闭。</p>`;
  else if (!g) body = `<p class="muted">轮到你时，助手会根据你的牌、位置和对手的动作，估算胜率和底池赔率，并说明理由。</p>`;
  else if (!myTurn) body = `<p class="muted">轮到你时给出建议。</p>`;
  else if (!S.advice && mode === 'ask' && !S.adviceAsked) body = `<p class="muted">先自己想一想，再看助手怎么说。</p><button class="btn ghost" id="as-show">看建议（H）</button>`;
  else if (!S.advice) body = `<p class="muted">计算中……</p>`;
  else {
    const a = S.advice;
    const eqBar = a.equity != null ? `<div class="bar"><span>你的胜率</span><i><b style="width:${pct(a.equity)}"></b></i><span>${pct(a.equity)}</span></div>` : '';
    const need = a.need ?? a.potOdds; // 按位置和隐含赔率折算后的需要胜率，和理由里的"实际需要"一致
    const needBar = need > 0 && a.equity != null ? `<div class="bar need"><span>需要胜率</span><i><b style="width:${pct(Math.min(1, need))}"></b></i><span>${pct(need)}</span></div>` : '';
    body = `<div class="muted">${esc(a.position)} · ${esc(a.holeText)} · ${esc(a.hand)}</div>
      <div class="rec-label">${esc(a.label)}</div>
      <div class="bars">${eqBar}${needBar}</div>
      ${needBar && NEED_WHY[a.needWhy] && Math.abs(need - a.potOdds) >= 0.01 ? `<p class="muted small" style="margin:4px 0 0">底池赔率是 ${pct(a.potOdds)}；${NEED_WHY[a.needWhy]}，所以实际需要约 ${pct(need)}。</p>` : ''}
      <ul class="reasons">${a.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      ${explainChoices().length ? `<div class="explain"><select id="as-brain" aria-label="请哪个模型讲解">${explainChoices().map(([v, t]) => `<option value="${esc(v)}" ${v === S.settings.explainBrain ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <button class="btn ghost" id="as-claude" ${S.claudeBusy ? 'disabled' : ''}>${S.claudeBusy ? '正在讲解…' : '请它讲讲这一步'}</button></div>` : ''}
      ${S.claudeText ? `<div class="claude-out">${esc(S.claudeText)}</div>` : ''}
      <p class="muted" style="margin:8px 0 0">胜率是按对手动作推测其范围后模拟出来的估计值，不是确定结果。</p>`;
  }
  el.innerHTML = `<header><h2>助手</h2>
    <label class="switch"><span>建议</span><select id="as-mode" aria-label="助手显示方式">
      <option value="auto" ${mode === 'auto' ? 'selected' : ''}>自动显示</option>
      <option value="ask" ${mode === 'ask' ? 'selected' : ''}>点一下再看</option>
      <option value="off" ${mode === 'off' ? 'selected' : ''}>关闭</option></select></label></header>${body}`;
}

function renderLog() {
  const g = S.game;
  if (!g) { $('log').innerHTML = '<li class="muted">还没开始。</li>'; $('notes').innerHTML = ''; return; }
  if (!g.handNo) { $('log').innerHTML = '<li class="muted">还没开始。</li>'; $('notes').innerHTML = ''; return; }
  const lines = logLines(E.viewFor(g, 0), nameOf);
  $('log').innerHTML = `<li class="muted">第 ${g.handNo} 手 · 盲注 ${g.sb}/${g.bb}</li>` + lines.map((l) => `<li class="${l.kind}">${esc(l.text)}</li>`).join('');
  $('log').scrollTop = 1e6;
  const review = g.stage === 'complete' && !S.lesson ? reviewHtml() : '';
  if (g.stage === 'complete' && S.notes.some((n) => n.seat !== 0)) {
    const SRC = { rule: '规则', fallback: '模型没答上，规则代打', script: '教程预设' };
    const anyHidden = S.notes.some((n) => n.seat !== 0 && hidden(g.players[n.seat]));
    $('notes').innerHTML = `<details class="notes" open><summary>复盘：对手这手是怎么想的</summary>${S.notes
      .filter((n) => n.seat !== 0)
      .map((n) => {
        const hide = hidden(g.players[n.seat]); // 理由里会带出风格，揭晓前不显示
        return `<div class="n"><b>${esc(nameOf(n.seat))}</b> · ${esc(E.STREET_NAMES[n.stage])} · ${esc(n.label)}${hide ? ' <span class="muted">（类型未揭晓）</span>' : SRC[n.src] || n.by ? ` <span class="muted">（${esc(n.by || SRC[n.src])}）</span>` : ''}
        ${!hide && n.reasons && n.reasons.length ? `<ul class="reasons">${n.reasons.map((r) => `<li>${esc(meAsYou(r))}</li>`).join('')}</ul>` : ''}</div>`;
      })
      .join('')}${anyHidden ? '<button class="btn ghost" id="a-reveal">揭晓对手类型（这一局不再隐藏）</button>' : ''}</details>`;
    if (review) $('notes').insertAdjacentHTML('afterbegin', review);
  } else $('notes').innerHTML = review;
}

// 机器人的理由是从它的视角写的，里面你的名字是引擎里的"玩家"：显示给你看时改成"你"
function meAsYou(r) {
  const me = S.game.players[0].name + '：';
  return r.startsWith(me) ? '你：' + r.slice(me.length) : r;
}

// 这手牌结束后，记录区顶部的简短复盘
function reviewHtml() {
  const g = S.game;
  const h = S.history[S.history.length - 1];
  if (!h || h.handNo !== g.handNo) return '';
  const { n, score } = S.stats;
  const verdict = handVerdict(h);
  return `<details class="notes review" open><summary>复盘：你这手的 ${h.decisions.length} 步</summary>${h.decisions
    .map((d) => `<div class="n"><b>${esc(E.STREET_NAMES[d.spot.stage])}</b> · 你：${esc(d.result.label)} ${badge(d.result)}
        <div class="muted">${esc(d.result.title)}${d.result.better ? `；更好：${esc(d.result.betterLabel)}` : ''}</div></div>`)
    .join('')}${verdict ? `<p class="small">${esc(verdict)}</p>` : ''}
    <div class="rv-entry"><button class="btn primary small" data-rvopen="hand">逐步复盘这手</button><button class="btn ghost small" data-rvopen="all">整局复盘（${S.history.length} 手）</button></div>
    <p class="muted small">本局准确率 ${Math.round(score / n)}（${n} 步）。评分用的是助手的估算，也会出错：和它不同时，值得想想为什么。</p></details>`;
}

// ---------- 渲染：开局设置 ----------
const ROOM_SEATS = [['', '空座'], ['friend', '朋友'], ['random', '随机机器人'], ['tag', '稳健型机器人'], ['lag', '激进型机器人'], ['station', '跟注站机器人'], ['rock', '紧弱型机器人'], ['pro', '均衡型机器人']];

// 联机：朋友打开邀请链接后，先起个昵称
function joinDialog() {
  const O = S.online;
  return `<div class="dialog" role="dialog" aria-label="加入房间"><h2>加入房间 <span class="room-code">${esc(O.code)}</span></h2>
    <p class="muted">起个昵称就能坐下。牌由房主的电脑来发，你只看得到自己的底牌；每一步限时，超时会自动过牌或弃牌。</p>
    <label class="field">昵称<input id="on-name" maxlength="12" autocomplete="nickname" value="${esc(S.settings.room.name || '')}" placeholder="最多 12 个字"></label>
    ${O.err ? `<p class="err">${esc(O.err)}</p>` : ''}
    <div class="big-start"><button class="btn primary" id="on-join"${O.busy ? ' disabled' : ''}>${O.busy ? '正在加入…' : '坐下'}</button><button class="btn ghost" id="on-quit">不加入了</button></div></div>`;
}

// 联机：房主开房间
function roomDialog() {
  const c = S.settings.room;
  const open = onlineMode() === 'host-open';
  const rows = c.seats
    .map((v, i) => `<div class="seat-row room-row"><span class="muted">${i + 2} 号座</span><select data-oseat="${i}" aria-label="第 ${i + 2} 个座位">${ROOM_SEATS.map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}${STYLES[k] ? ' · ' + STYLES[k].desc : ''}</option>`).join('')}</select></div>`)
    .join('');
  return `<div class="dialog" role="dialog" aria-label="开联机房间"><h2>开联机房间</h2>
    <p class="muted">你坐 1 号座，这台电脑当房主：洗牌、发牌、替机器人出牌都在这里，每个人只收到自己的底牌。其他座位留给朋友，或者放机器人。朋友打开邀请地址、起个昵称就能坐下。</p>
    ${open ? '' : '<p class="err">现在的服务器只接受这台电脑，朋友连不进来。要和别人打，关掉服务器，用 <code>npm run host</code> 重新启动。</p>'}
    <label class="field">你的昵称<input id="on-name" maxlength="12" value="${esc(c.name || '')}" placeholder="房主"></label>
    <div class="seat-rows">${rows}</div>
    <div class="fields">
      <label class="field">起始筹码<select id="on-chips">${[[1000, '50 个大盲（1,000）'], [2000, '100 个大盲（2,000）'], [4000, '200 个大盲（4,000）']].map(([v, t]) => `<option value="${v}" ${c.chips === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="field">每一步限时<select id="on-turn">${[20, 30, 60].map((v) => `<option value="${v}" ${c.turn === v ? 'selected' : ''}>${v} 秒</option>`).join('')}</select></label>
    </div>
    <label class="switch"><input type="checkbox" id="on-assist" ${c.assist ? 'checked' : ''}> 允许用助手（轮到自己时看胜率和建议）</label>
    <p class="muted">这是现金桌：输光了可以补码接着打，输光的机器人自动补码。每手结束后照样能复盘。</p>
    <div class="big-start"><button class="btn primary" id="on-create">创建房间</button><button class="btn ghost" id="on-cancel">取消</button></div></div>`;
}

function renderOverlay() {
  const ov = $('overlay');
  if (S.online) {
    ov.hidden = !!S.online.token;
    if (!ov.hidden) ov.innerHTML = joinDialog();
    return;
  }
  if (S.setup === 'online') {
    ov.hidden = false;
    ov.innerHTML = roomDialog();
    return;
  }
  if (!(S.setup || !S.game)) { ov.hidden = true; return; }
  ov.hidden = false;
  const seats = S.settings.seats;
  const anyModel = seats.some((x) => x.style && x.brain !== 'rule');
  const rows = seats
    .map((x, i) => {
      const model = x.style && x.brain !== 'rule';
      const rnd = x.style === 'random';
      const name = !x.style ? '空座' : model ? brainName(x.brain) : rnd ? '随机' : PERSONAS[x.style].name;
      const gameSeat = 1 + seats.slice(0, i).filter((y) => y.style).length; // 开局后坐的位置，头像颜色和桌上一致
      const av = !x.style ? '' : avatar(model ? 'llm' : rnd ? 'anon' : x.style, model || rnd ? BOT_COLORS[gameSeat % BOT_COLORS.length] : undefined);
      return `<div class="seat-row"><div class="avatar">${av}</div><b>${esc(name)}</b>
      <select data-style="${i}" aria-label="第 ${i + 1} 个座位的风格">${STYLE_OPTIONS.map(([v, t]) => `<option value="${v}" ${v === x.style ? 'selected' : ''}>${t}${v === 'random' ? ' · ' + RANDOM_DESC : v ? ' · ' + STYLES[v].desc : ''}</option>`).join('')}</select>
      <select data-brain="${i}" aria-label="第 ${i + 1} 个座位由谁来打" ${x.style ? '' : 'disabled'}>${brainOptions(x.brain).map(([v, t, dis]) => `<option value="${esc(v)}" ${v === x.brain ? 'selected' : ''} ${dis && v !== x.brain ? 'disabled' : ''}>${esc(t)}</option>`).join('')}</select></div>`;
    })
    .join('');
  const noServer = S.brains === null;
  ov.innerHTML = `<div class="dialog" role="dialog" aria-label="开局设置"><h2>开一桌</h2>
    <p class="muted">选 1 到 5 位对手。每个座位选一种<b>风格</b>，再选<b>由谁来打</b>：规则机器人，或者接一个大模型 / 外部扑克 AI。接模型的座位会把风格当作"人设"，模型出错时按这个风格由规则代打。盲注 10/20，筹码是虚拟的。</p>
    <div class="seat-head"><span></span><span></span><span>风格</span><span>由谁来打</span></div>
    <div class="seat-rows">${rows}</div>
    <div class="seat-tools"><button class="btn ghost small" id="set-all-random">有人的座位全部改成随机</button><span class="muted">选"随机"的座位开局才抽风格，桌上不显示类型、名字和头像也不透露；助手和其他机器人同样不知道。输光、赢光或点"揭晓"后公开。</span></div>
    ${noServer ? `<p class="muted">${window.claude
      ? '想接 Gemini、GPT / Codex、DeepSeek、本地模型或外部扑克 AI？要在自己电脑上运行项目自带的小服务器（见 README）：在 claude.ai 上打开的版本只能调用 Claude，浏览器会拦下发往其他网站的请求。'
      : '这个在线版本只有规则机器人。想让大模型（Claude、Gemini、GPT / Codex、DeepSeek、本地模型）或外部扑克 AI 坐上牌桌，要下载项目、在自己电脑上运行自带的小服务器（见 README）。'}</p>` : ''}
    <div class="fields">
      <label class="field">起始筹码<select id="set-chips">${[[1000, '50 个大盲（1,000）'], [2000, '100 个大盲（2,000）'], [4000, '200 个大盲（4,000）']].map(([v, t]) => `<option value="${v}" ${S.settings.chips === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="field">助手<select id="set-assist">${[['auto', '自动显示建议'], ['ask', '点一下再看'], ['off', '关闭']].map(([v, t]) => `<option value="${v}" ${S.settings.assist === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      ${seats.some((x) => x.style && x.brain === 'page-claude') ? `<label class="field">网页内置 Claude 出牌<select id="set-tier"><option value="quick" ${S.settings.tier === 'quick' ? 'selected' : ''}>快（几秒）</option><option value="default" ${S.settings.tier === 'default' ? 'selected' : ''}>深思（慢一些，超过 ${LIMIT_S} 秒就由规则代打）</option></select></label>` : ''}
    </div>
    ${anyModel ? `<label class="switch"><input type="checkbox" id="set-save" ${S.settings.saveFolded ? 'checked' : ''}> 我弃牌后，模型座位改由规则代打（省调用次数）</label>
      <p class="muted">模型座位每轮到它就调用一次：网页内置 Claude 用的是你自己的 Claude 用量，服务器上的模型用的是你配置的 API key。每一步最多等 ${LIMIT_S} 秒，超时或出错都不重试，这一步直接由规则代打；连续 ${SLOW_STRIKES} 次超时，这一局里改由规则代打。思考时可以点"跳过"。</p>` : ''}
    <div class="big-start"><button class="btn primary" id="set-start">开始对局</button>${S.game ? '<button class="btn ghost" id="set-cancel">取消</button>' : ''}</div>
    ${onlineMode()?.startsWith('host') ? '<p class="online-entry">想和朋友一起打？<button class="btn ghost small" id="set-online">开联机房间</button></p>' : ''}</div>`;
}

// ---------- 渲染：教程 ----------
function renderLearn() {
  $('lesson-list').innerHTML = LESSONS.map((l) => `<li class="${S.progress[l.id] ? 'done' : ''}"><button data-lesson="${l.id}" aria-current="${S.lessonId === l.id}">
    <span class="num">${S.progress[l.id] ? '✓' : l.id}</span><span><b>${esc(l.title)}</b><small>${esc(l.sub)}</small></span></button></li>`).join('');
  renderLesson(S.lessonId, $('stage'), {
    startLessonHand,
    startPractice,
    markDone: (id) => { markDone(id); renderLearnList(); },
    cardHtml,
  });
}
function renderLearnList() {
  document.querySelectorAll('#lesson-list li').forEach((li) => {
    const id = +li.querySelector('button').dataset.lesson;
    li.className = S.progress[id] ? 'done' : '';
    li.querySelector('.num').textContent = S.progress[id] ? '✓' : id;
  });
}

function render() {
  if (S.view === 'play') {
    renderRoom();
    renderTable();
    renderActions();
    renderAssist();
    renderLog();
    renderOverlay();
  }
}

function setView(v) {
  S.view = v;
  if (v !== 'play' && S.rv) { S.rv = null; renderReviewOv(); }
  $('view-learn').hidden = v !== 'learn';
  $('view-play').hidden = v !== 'play';
  $('view-stats').hidden = v !== 'stats';
  for (const k of ['learn', 'play', 'stats']) $('tab-' + k).setAttribute('aria-current', v === k ? 'page' : 'false');
  if (v === 'learn') renderLearn();
  else if (v === 'stats') renderStats();
  else render();
  store.set('view', v);
}

// ---------- 事件 ----------
function bind() {
  $('tab-learn').onclick = () => setView('learn');
  $('tab-stats').onclick = () => setView('stats');
  $('view-stats').addEventListener('click', onStatsClick);
  $('tab-play').onclick = () => { if (S.lesson && S.lesson.done && !S.online) { S.lesson = null; S.game = null; } setView('play'); };
  $('lesson-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lesson]');
    if (!b) return;
    S.lessonId = +b.dataset.lesson;
    renderLearn();
    $('stage').scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  $('btn-setup').onclick = () => { S.setup = true; render(); };

  $('view-play').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const id = t.id;
    if (t.dataset.rvopen) openReview(t.dataset.rvopen);
    else if (t.dataset.copy) navigator.clipboard.writeText(t.dataset.copy).then(() => toast('邀请地址已复制'), () => toast('复制失败，请手动选中复制'));
    else if (id === 'a-fold') humanAct({ type: 'fold' });
    else if (id === 'a-check') humanAct({ type: 'check' });
    else if (id === 'a-call') humanAct({ type: 'call' });
    else if (id === 'a-raise') humanAct({ type: 'raise', amount: S.raiseTo });
    else if (t.dataset.preset) setRaise(presetAmount(t.dataset.preset));
    else if (id === 'a-next') nextHand();
    else if (id === 'a-skip') S.llmCtrl?.abort();
    else if (id === 'a-again') newGame();
    else if (id === 'a-reveal') { revealStyles(); render(); }
    else if (id === 'a-why') $('assist').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    else if (id === 'set-all-random') { for (const x of S.settings.seats) if (x.style) x.style = 'random'; render(); }
    else if (id === 'a-setup') { S.over = null; S.setup = true; render(); }
    else if (id === 'a-next-lesson') { S.lesson = null; S.game = null; S.lessonId = SCRIPT.lessonId + 1; setView('learn'); }
    else if (id === 'a-replay') startLessonHand();
    else if (id === 'as-show') { S.adviceAsked = true; computeAdvice(); render(); }
    else if (id === 'as-claude') askClaude();
    else if (id === 'set-start') {
      if (!S.settings.seats.some((x) => x.style)) return toast('至少要选 1 位对手');
      store.set('settings', S.settings);
      newGame();
    } else if (id === 'set-cancel') { S.setup = false; render(); }
    else if (id === 'set-online') { S.setup = 'online'; render(); }
    else if (id === 'on-cancel') { S.setup = true; render(); }
    else if (id === 'on-create') createRoom();
    else if (id === 'on-join') joinRoom();
    else if (id === 'on-quit') endOnline();
    else if (id === 'on-start') roomCmd('start');
    else if (id === 'on-rebuy') roomCmd('rebuy');
    else if (id === 'on-back') roomCmd('back');
    else if (id === 'on-leave' || id === 'on-close') { S.online.confirm = true; render(); }
    else if (id === 'on-quit-no') { S.online.confirm = false; render(); }
    else if (id === 'on-leave-yes') roomCmd('leave');
    else if (id === 'on-close-yes') roomCmd('close');
  });
  $('view-play').addEventListener('focusin', (e) => { if (e.target.classList.contains('room-link')) e.target.select(); });
  $('view-play').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'on-name') (S.online ? joinRoom : createRoom)(); });
  $('view-play').addEventListener('input', (e) => {
    if (e.target.id === 'on-name') { S.settings.room.name = e.target.value; store.set('settings', S.settings); }
    else if (e.target.id === 'a-range') setRaise(e.target.value);
    else if (e.target.id === 'a-amt') setRaise(e.target.value);
  });
  $('view-play').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.style != null) { S.settings.seats[+t.dataset.style].style = t.value; render(); }
    else if (t.dataset.brain != null) { S.settings.seats[+t.dataset.brain].brain = t.value; render(); }
    else if (t.id === 'set-save') S.settings.saveFolded = t.checked;
    else if (t.id === 'as-brain') { S.settings.explainBrain = t.value; store.set('settings', S.settings); }
    else if (t.id === 'set-chips') S.settings.chips = +t.value;
    else if (t.id === 'set-assist') S.settings.assist = t.value;
    else if (t.id === 'set-tier') S.settings.tier = t.value;
    else if (t.dataset.oseat != null) S.settings.room.seats[+t.dataset.oseat] = t.value;
    else if (t.id === 'on-chips') S.settings.room.chips = +t.value;
    else if (t.id === 'on-turn') S.settings.room.turn = +t.value;
    else if (t.id === 'on-assist') S.settings.room.assist = t.checked;
    else if (t.id === 'as-mode') {
      S.settings.assist = t.value;
      store.set('settings', S.settings);
      if (t.value === 'auto' && S.game && S.game.toAct === 0 && !S.advice) computeAdvice();
      render();
    }
  });
  $('review').addEventListener('click', onReviewClick);
  document.addEventListener('keydown', (e) => {
    if (S.rv) {
      if (e.key === 'Escape') closeReview();
      else if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
      else if (e.key === 'ArrowLeft' && S.rv.mode === 'step') moveStep(-1);
      else if (e.key === 'ArrowRight' && S.rv.mode === 'step') moveStep(1);
      return;
    }
    if (S.view !== 'play' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
    const k = e.key.toLowerCase();
    const g = S.game;
    if (k === 'n') return S.online ? undefined : nextHand();
    if (k === 'm') return toggleSound();
    if (!g || g.toAct !== 0 || g.roundOver) return;
    const la = E.legalActions(g);
    if (k === 'f' && la.canCall) humanAct({ type: 'fold' });
    else if (k === 'c') humanAct({ type: la.canCheck ? 'check' : 'call' });
    else if (k === 'r' && la.canRaise) humanAct({ type: 'raise', amount: S.raiseTo });
    else if (k === 'h' && S.settings.assist === 'ask') { S.adviceAsked = true; computeAdvice(); render(); }
  });
}

// 能做文字讲解的模型（外部扑克 AI 不行）
function explainChoices() {
  const out = [];
  if (S.sample && !S.off['page-claude']) out.push(['page-claude', 'Claude（网页内置）']);
  for (const b of S.brains || []) if (b.ready && b.type !== 'http' && !S.off['srv:' + b.id]) out.push(['srv:' + b.id, b.name]);
  return out;
}

async function askClaude() {
  const g = S.game;
  if (!S.advice || S.claudeBusy || !g) return;
  const choices = explainChoices();
  const brain = choices.some((c) => c[0] === S.settings.explainBrain) ? S.settings.explainBrain : choices[0]?.[0];
  if (!brain) return;
  S.claudeBusy = true;
  S.claudeText = '';
  const key = S.adviceKey;
  render();
  try {
    const text = await brainExplain(brain, E.viewFor(g, 0), S.advice, {
      onText: ({ text }) => { if (S.adviceKey === key) { S.claudeText = text; renderAssist(); } },
    });
    if (text && S.adviceKey === key) S.claudeText = text;
  } catch (e) {
    const code = e && e.code;
    if (e && e.text && S.adviceKey === key) S.claudeText = e.text + '\n（回答中断）';
    toast(`${brainName(brain)}：${ERROR_TEXT[code] || '暂时没回应，可以稍后再试'}`);
    if (isFatal(code)) S.off[brain] = code;
  }
  S.claudeBusy = false;
  render();
}

// ---------- 复盘界面 ----------
function explainBrain() {
  const choices = explainChoices();
  const pick = choices.find((c) => c[0] === S.settings.explainBrain) || choices[0];
  return pick || null;
}

function renderReviewOv() {
  const el = $('review');
  document.documentElement.classList.toggle('rv-open', !!S.rv);
  if (!S.rv) { el.hidden = true; return; }
  el.hidden = false;
  const b = explainBrain();
  $('review-panel').innerHTML = renderReview(S.history, S.rv, {
    cardHtml, esc,
    canExplain: (hi, di) => !!(b && S.history[hi]?.decisions[di]?.view),
    explainName: b ? b[1] : '',
  });
}

const stepState = (hi, di) => ({ mode: 'step', hi, di, reveal: false, tries: [], trying: false, explain: null });

function openReview(which) {
  if (!S.history.length) return toast('还没有可以复盘的决策，打几手再来');
  S.rvReturn = document.activeElement;
  S.rv = which === 'hand' ? stepState(S.history.length - 1, 0) : { mode: 'summary' };
  renderReviewOv();
  $('review-panel').scrollTop = 0;
  $('review-panel').focus();
}

function closeReview() {
  S.rv = null;
  renderReviewOv();
  if (S.rvReturn && document.contains(S.rvReturn)) S.rvReturn.focus();
}

function moveStep(dir) {
  const steps = flatSteps(S.history);
  const i = steps.findIndex(([a, b]) => a === S.rv.hi && b === S.rv.di) + dir;
  if (i < 0 || i >= steps.length) return;
  S.rv = stepState(...steps[i]);
  renderReviewOv();
  $('review-panel').scrollTop = 0;
}

function onReviewClick(e) {
  if (e.target === $('review')) return closeReview(); // 点遮罩空白处关闭
  const t = e.target.closest('[data-rv]');
  if (!t || t.disabled) return;
  const [cmd, a, b] = t.dataset.rv.split(':');
  const R = S.rv;
  if (cmd === 'close') return closeReview();
  if (cmd === 'summary') S.rv = { mode: 'summary' };
  else if (cmd === 'go') S.rv = stepState(+a, +b);
  else if (cmd === 'prev') return moveStep(-1);
  else if (cmd === 'next') return moveStep(1);
  else if (cmd === 'retry') R.trying = true;
  else if (cmd === 'reveal') R.reveal = true;
  else if (cmd === 'try') {
    const d = S.history[R.hi].decisions[R.di];
    const res = tryAgain(d.spot, +a);
    if (res) R.tries.push(res);
    // 选对了，或者错了两次，就把解析给出来
    if (res && (res.result.score >= 90 || R.tries.length >= 2)) R.reveal = true;
  } else if (cmd === 'explain') return explainStep();
  renderReviewOv();
  if (cmd === 'go' || cmd === 'summary') $('review-panel').scrollTop = 0;
}

async function explainStep() {
  const R = S.rv;
  const d = R && S.history[R.hi]?.decisions[R.di];
  const b = explainBrain();
  if (!d || !d.view || !b || R.explain?.busy) return;
  const brain = b[0];
  R.explain = { busy: true, text: '' };
  renderReviewOv();
  const advice = {
    label: d.spot.adv.label,
    reasons: [...d.spot.adv.reasons, `学生当时实际的选择：${d.result.label}。复盘评价：${d.result.name}（${d.result.title}）。请顺带点评学生的这个选择。`],
  };
  try {
    const text = await brainExplain(brain, d.view, advice, {
      onText: ({ text }) => { if (S.rv === R) { R.explain.text = text; renderReviewOv(); } },
    });
    if (text) R.explain.text = text; // 没有流式回调时，用最终结果
  } catch (e) {
    const code = e && e.code;
    if (e && e.text) R.explain.text = e.text + '\n（回答中断）';
    toast(`${brainName(brain)}：${ERROR_TEXT[code] || '暂时没回应，可以稍后再试'}`);
    if (isFatal(code)) S.off[brain] = code;
  }
  R.explain.busy = false;
  if (S.rv === R) renderReviewOv();
}

// ---------- 启动 ----------
function start(data = {}) {
  const saved = store.get('settings', null);
  if (saved) S.settings = { ...S.settings, ...saved };
  if (data && data.v === 1) {
    S.settings = { ...S.settings, ...(data.settings || {}) };
    S.game = data.game || null;
    S.lesson = data.lesson || null;
    S.lessonId = data.lessonId || 1;
    S.over = data.over || null;
    if (data.stats && 'score' in data.stats) S.stats = data.stats;
    S.gmeta = data.gmeta || null;
    S.habits = data.habits || {};
    S.history = data.history || [];
    S.hand = data.hand || null;
    S.view = data.view || 'learn';
  } else {
    S.view = store.get('view', Object.keys(S.progress).length ? 'play' : 'learn');
  }
  S.settings.seats = migrateSeats(S.settings.seats);
  S.settings.room = { name: '', seats: ['friend', 'friend', 'tag', '', ''], chips: 2000, turn: 30, assist: true, ...(S.settings.room || {}) };
  while (S.settings.seats.length < 5) S.settings.seats.push({ style: '', brain: 'rule' });
  // 复盘记录里的完整视图只留在内存里（给模型讲解用），快照里去掉，省空间
  const lite = (h) => h && { ...h, decisions: h.decisions.map(({ view, ...d }) => d) };
  window.claude?.hot?.snapshot?.(() => ({
    v: 1, view: S.view, settings: S.settings, game: S.online ? null : S.game, lesson: S.lesson, lessonId: S.lessonId, over: S.over, stats: S.stats, gmeta: S.gmeta, habits: S.habits,
    history: S.history.map(lite), hand: lite(S.hand),
  }));
  bind();
  // 音效：浏览器要用户先点一下或按一下键才允许出声
  snd.setOn(S.settings.sound !== false);
  renderSoundBtn();
  $('snd')?.addEventListener('click', toggleSound);
  for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => snd.unlock(), true);
  // 开局设置的遮罩从标题栏下方开始，标题栏里的页面切换始终能点
  const hdr = document.querySelector('claude-header');
  if (hdr) {
    const setH = () => document.documentElement.style.setProperty('--hdr', hdr.getBoundingClientRect().height + 'px');
    setH();
    window.ResizeObserver ? new ResizeObserver(setH).observe(hdr) : window.addEventListener('resize', setH);
  }
  setView(S.view);
  // 先知道哪些模型能用，再让恢复的牌局继续（否则第一步会被规则代打）
  // 联机邀请链接：?room=房间号
  const code = onlineMode() && new URLSearchParams(location.search).get('room');
  if (code && /^[A-Za-z0-9]{6}$/.test(code)) enterRoom(code.toUpperCase());
  Promise.all([
    getSample().then((s) => { S.sample = s; }),
    getServerBrains().then((b) => { S.brains = b; }),
  ]).then(() => {
    if (S.online) render();
    else if (S.game) step();
    else if (S.view === 'play') render();
  });
}

if (window.claude?.hot?.ready) window.claude.hot.ready(start);
else start(window.claude?.hot?.data ?? {});

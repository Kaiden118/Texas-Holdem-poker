// 新手教程：5 课。答案都由引擎/评估器/开池表实时算出，保证和机器人用的是同一套规则。
import { parseCards, parseCard, RANKS } from '../engine/cards.js';
import { evaluate, describeScore } from '../engine/evaluator.js';
import { CHART_W, KEYS, KEY_INDEX, rangePercent, parseRange, POS_NAMES } from '../ai/ranges.js';
import { equityVsRanges } from '../ai/equity.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x, d = 0) => (x * 100).toFixed(d) + '%';

export const LESSONS = [
  { id: 1, title: '牌型大小', sub: '10 种牌型从大到小，外加 6 道小测验' },
  { id: 2, title: '跟着教练打一手', sub: '下注轮、过牌、跟注、摊牌，一步步来' },
  { id: 3, title: '位置与起手牌', sub: '为什么坐得越靠后，能玩的牌越多' },
  { id: 4, title: '底池赔率', sub: '跟不跟注，用数字说话' },
  { id: 5, title: '实战练习', sub: '对两个简单对手，助手全程给建议' },
];

// ---------- 第 2 课：预设好的一手牌 ----------
export const SCRIPT = {
  lessonId: 2,
  players: [
    { name: '玩家', kind: 'human', chips: 2000 },
    { name: '教练', kind: 'bot', style: 'pro', chips: 2000 },
  ],
  button: 0,
  rig: { holes: { 0: ['As', 'Kd'], 1: ['Qc', 'Jc'] }, board: ['Ks', '7h', '2c', '9d', '4s'] },
  bot: {
    preflop: [{ type: 'call', why: 'Q♣ J♣ 同花连张，在大盲位只需再补 40，跟注看翻牌。' }],
    flop: [
      { type: 'check', why: 'K 7 2 没击中，先过牌。' },
      { type: 'call', why: '对手下注半池，我还有两张高牌和后门听牌，跟一次看转牌。' },
    ],
    turn: [{ type: 'check', why: '转牌 9 给了我卡顺听牌（等一张 10），先过牌。' }],
    river: [{ type: 'raise', amount: 120, why: '没补中，只剩 Q 高。对手转牌过牌显得不强，下注半个底池诈唬一次。' }],
  },
  intro: '这是一对一的单挑局。',
  steps: [
    {
      text: '这是一对一的单挑局。你坐庄（牌桌上的 D 按钮），单挑时庄家同时是小盲，先下 10；教练是大盲，下 20。\n\n你的底牌是 A♠ K♦，属于前 5% 的强牌。翻牌前由你先行动。拿到好牌要主动加注：点亮着的「加注到 60」（3 个大盲）。',
      expect: { type: 'raise', amount: 60 },
      after: '很好。教练需要再补 40 才能继续，看看他怎么选……',
    },
    {
      text: '教练跟注了，底池现在是 120。发出三张公共牌（翻牌）：K♠ 7♥ 2♣。\n\n你用 K♦ 配成了"顶对"（和桌上最大的牌成对），另一张 A 是最大的"踢脚"，牌很强。教练先行动，他过牌了。\n\n现在下注约半个底池（60），让对手想看下一张牌就得付钱：点「下注 60」。',
      expect: { type: 'raise', amount: 60 },
      after: '下注了。教练要么跟 60，要么弃牌……',
    },
    {
      text: '教练跟注，底池 240。转牌是 9♦，教练又过牌。\n\n这张牌没改变什么。这次练习"过牌"：不下注，直接看河牌，控制底池大小。点「过牌」。',
      expect: { type: 'check' },
      after: '你过牌了。发最后一张公共牌（河牌）……',
    },
    {
      text: '河牌是 4♠。教练突然下注 120！\n\n算一下：底池 240，他下了 120，你跟 120 后底池一共 480。你出 120 去争 480，只要赢的机会超过 120 ÷ 480 = 25% 就值得跟。\n\n你的一对 K 带 A 踢脚，在这里赢的机会远超 25%。点「跟注 120」。',
      expect: { type: 'call' },
      after: '跟注！双方亮牌……',
    },
  ],
  outro: '摊牌：你的一对 K 赢了教练的 Q 高牌，他刚才是在诈唬。你赢下 480 的底池。\n\n这一课学到的：\n· 翻牌前，好牌主动加注；\n· 击中好牌后下注，让对手付钱看牌；\n· 被下注时，用"跟注额 ÷ 跟注后底池"算出需要的胜率，再决定跟不跟。\n\n点下方「下一课」，学习位置和起手牌。',
};

// ---------- 渲染 ----------
export function renderLesson(id, el, api) {
  const f = { 1: lesson1, 2: lesson2, 3: lesson3, 4: lesson4, 5: lesson5 }[id] || lesson1;
  f(el, api);
}

const cards = (str, api, cls = 'sm') => parseCards(str).map((c) => api.cardHtml(c, cls)).join('');

function lesson1(el, api) {
  const RANKS_LIST = [
    ['皇家同花顺', 'As Ks Qs Js Ts', '同一花色的 10、J、Q、K、A'],
    ['同花顺', '9h 8h 7h 6h 5h', '同一花色、点数连续的 5 张'],
    ['四条', '7c 7d 7h 7s Kd', '4 张同点数的牌'],
    ['葫芦', 'Qc Qd Qh 4s 4d', '三条加一对'],
    ['同花', 'Ah Jh 8h 4h 2h', '5 张同一花色，不用连续'],
    ['顺子', '9c 8d 7h 6s 5c', '5 张点数连续，花色不限'],
    ['三条', '8c 8d 8h Ks 3d', '3 张同点数的牌'],
    ['两对', 'Kc Kd 7h 7s 2c', '两个对子'],
    ['一对', 'Jc Jd 9h 5s 2d', '一个对子'],
    ['高牌', 'Ac Jd 8h 5s 3d', '什么都没组成，比最大的那张'],
  ];
  const QS = [
    ['Ks Kh 7d 4c 2s', '9c 9d 5h 5s 3d'],
    ['2h 6h 9h Jh Kh', '8c 9d Ts Jh Qc'],
    ['As Ad Qc 8h 3s', 'Ac Ah Jd 9s 8c'],
    ['Ac 2d 3h 4s 5c', '2c 3d 4h 5s 6d'],
    ['7c 7d 7h 4s 4c', 'Qs Qd Qc Qh 2s'],
    ['Ks Qd Jc Th 9s', 'Kh Qc Jd Ts 9d'],
  ];
  el.innerHTML = `<h1>牌型大小</h1>
    <p>每人发 2 张只有自己能看到的<b>底牌</b>，桌上最多再发 5 张大家共用的<b>公共牌</b>。摊牌时，从这 7 张里任选 5 张，组成最大的牌型。</p>
    <div class="ranks">${RANKS_LIST.map(([n, c, d], i) => `<div class="rank-row"><span class="no">${i + 1}</span><b>${n}</b><span class="cards">${cards(c, api)}</span><span class="d">${d}</span></div>`).join('')}</div>
    <p>同一牌型就比点数：A 最大，2 最小。只有在 A-2-3-4-5 这个最小的顺子里，A 当 1 用。点数一样就比剩下的牌（叫<b>踢脚</b>），5 张完全一样就平分底池。花色不分大小。</p>
    <h3>小测验：哪手牌大？</h3>
    <div class="quiz">${QS.map(([a, b], i) => `<div class="q" data-q="${i}"><b>第 ${i + 1} 题</b>
      <div class="hands"><div class="hand"><span class="muted">左手</span><div class="cards">${cards(a, api)}</div></div>
      <div class="hand"><span class="muted">右手</span><div class="cards">${cards(b, api)}</div></div></div>
      <div class="opts"><button class="btn ghost" data-ans="a">左边大</button><button class="btn ghost" data-ans="b">右边大</button><button class="btn ghost" data-ans="t">一样大</button></div>
      <div class="fb" aria-live="polite"></div></div>`).join('')}</div>
    <p id="q-score" class="muted" aria-live="polite"></p>`;
  const answered = {};
  el.onclick = (e) => {
    const b = e.target.closest('[data-ans]');
    if (!b) return;
    const q = b.closest('.q');
    const i = +q.dataset.q;
    const [a, c] = QS[i];
    const sa = evaluate(parseCards(a)), sb = evaluate(parseCards(c));
    const truth = sa > sb ? 'a' : sb > sa ? 'b' : 't';
    const ok = b.dataset.ans === truth;
    if (!(i in answered)) answered[i] = ok;
    const why = truth === 't' ? `两手都是「${describeScore(sa)}」，5 张点数完全一样，平分。` : `左边是「${describeScore(sa)}」，右边是「${describeScore(sb)}」。`;
    const fb = q.querySelector('.fb');
    fb.className = 'fb ' + (ok ? 'ok' : 'no');
    fb.textContent = (ok ? '✓ 答对了。' : '✗ 不对。') + why;
    const n = Object.keys(answered).length;
    const right = Object.values(answered).filter(Boolean).length;
    el.querySelector('#q-score').textContent = `已答 ${n}/6，第一次就答对 ${right} 题。` + (n === 6 ? (right >= 5 ? '牌型掌握得不错，去上第 2 课吧。' : '可以再看看上面的牌型表。') : '');
    if (n === 6) api.markDone(1);
  };
}

function lesson2(el, api) {
  el.innerHTML = `<h1>跟着教练打一手</h1>
    <p>一手牌最多有 4 轮下注：<b>翻牌前</b>（只有底牌）、<b>翻牌</b>（发 3 张公共牌）、<b>转牌</b>（第 4 张）、<b>河牌</b>（第 5 张）。每一轮，轮到你时可以：</p>
    <div class="ranks">
      <div class="rank-row"><span class="no">·</span><b>过牌</b><span></span><span class="d">本轮还没人下注时，不下注，把行动交给下一位</span></div>
      <div class="rank-row"><span class="no">·</span><b>下注 / 加注</b><span></span><span class="d">放更多筹码进底池，别人要跟上才能继续</span></div>
      <div class="rank-row"><span class="no">·</span><b>跟注</b><span></span><span class="d">补到和别人一样多的下注</span></div>
      <div class="rank-row"><span class="no">·</span><b>弃牌</b><span></span><span class="d">放弃这手牌，已经下的筹码拿不回来</span></div>
    </div>
    <p>每手开始前，庄家左边两位要先下<b>小盲</b>和<b>大盲</b>（本游戏是 10 和 20），保证底池里有东西可争。</p>
    <p>这一课会在牌桌上发一手预设好的牌，教练会一步步告诉你该点哪个按钮、为什么。</p>
    <div class="big-start"><button class="btn primary" id="l2-go">到牌桌上开始</button></div>`;
  el.onclick = (e) => { if (e.target.id === 'l2-go') api.startLessonHand(); };
}

function lesson3(el, api) {
  const order = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
  const spots = { UTG: [12, 50], HJ: [26, 12], CO: [74, 12], BTN: [88, 50], SB: [70, 88], BB: [30, 88] };
  const share = (k) => pct(rangePercent(CHART_W[k]));
  const firstPos = (key) => order.slice(0, 4).find((p) => CHART_W[p][KEY_INDEX[key]] > 0);
  const shade = { UTG: '#34c6b8', HJ: '#2a9d93', CO: '#1f756e', BTN: '#174f4b' };
  let grid = '';
  for (let r = 12; r >= 0; r--)
    for (let c = 12; c >= 0; c--) {
      const key = r === c ? RANKS[r] + RANKS[c] : r > c ? RANKS[r] + RANKS[c] + 's' : RANKS[c] + RANKS[r] + 'o';
      const fp = firstPos(key);
      grid += `<span style="background:${fp ? shade[fp] : '#00000033'};color:${fp === 'UTG' ? '#06221f' : 'var(--ivory)'}" title="${key}${fp ? '：从' + POS_NAMES[fp] + '起开池' : '：按钮位也不开池'}">${key}</span>`;
    }
  const QS = [
    ['UTG', 'Kc 9d'], ['BTN', 'Kc 9d'], ['UTG', '5s 5h'], ['CO', 'Ad 5c'],
    ['HJ', '8h 7h'], ['UTG', 'Qd Jc'], ['SB', 'Js 7s'], ['CO', 'Th 7c'],
  ];
  const keyOf = (str) => {
    const [a, b] = parseCards(str);
    const ra = a >> 2, rb = b >> 2;
    const hi = Math.max(ra, rb), lo = Math.min(ra, rb);
    return hi === lo ? RANKS[hi] + RANKS[lo] : RANKS[hi] + RANKS[lo] + ((a & 3) === (b & 3) ? 's' : 'o');
  };
  el.innerHTML = `<h1>位置与起手牌</h1>
    <p>每手结束，庄家按钮顺时针移一位。翻牌前从大盲左边的人开始说话，翻牌后从庄家左边开始说话。所以<b>按钮位</b>在翻牌后总是最后行动：能先看完所有人的动作再决定，这叫<b>位置优势</b>。</p>
    <div class="posmap"><div class="felt"></div>${Object.entries(spots).map(([k, [x, y]]) => `<div class="pm" style="left:${x}%;top:${y}%"><b>${POS_NAMES[k]}</b>${k === 'BB' ? '多数时候是防守' : '开池约 ' + share(k)}</div>`).join('')}</div>
    <p>位置越靠前，后面还没说话的人越多，有人拿到大牌的可能越大，所以只能玩更强的牌。上面的百分比是本游戏机器人和助手用的<b>开池范围</b>：前面没人加注时，会主动加注的牌占全部起手牌的比例。它参考常见的 6 人桌开池表做了简化，不是求解器算出的最优解。</p>
    <h3>起手牌表</h3>
    <p class="muted">对角线是对子；右上角是同花（s），左下角是不同花（o）。颜色越亮，越靠前的位置就能开池。</p>
    <div class="scroll"><div class="hand-grid">${grid}</div></div>
    <div class="grid-key">${order.slice(0, 4).map((p) => `<span><i style="background:${shade[p]}"></i>${POS_NAMES[p]}起</span>`).join('')}<span><i style="background:#00000033"></i>不开池</span></div>
    <h3>小测验：前面的人都弃牌了，你要加注开池吗？</h3>
    <div class="quiz">${QS.map(([pos, h], i) => `<div class="q" data-q="${i}"><b>${POS_NAMES[pos]}</b>，拿到 <span style="display:inline-flex;gap:4px;vertical-align:middle">${cards(h, api)}</span>
      <div class="opts" style="margin-top:8px"><button class="btn ghost" data-ans="raise">加注开池</button><button class="btn ghost" data-ans="fold">弃牌</button></div><div class="fb" aria-live="polite"></div></div>`).join('')}</div>
    <p id="q-score" class="muted" aria-live="polite"></p>`;
  const answered = {};
  el.onclick = (e) => {
    const b = e.target.closest('[data-ans]');
    if (!b) return;
    const q = b.closest('.q');
    const i = +q.dataset.q;
    const [pos, h] = QS[i];
    const key = keyOf(h);
    const inRange = CHART_W[pos][KEY_INDEX[key]] > 0;
    const ok = (b.dataset.ans === 'raise') === inRange;
    if (!(i in answered)) answered[i] = ok;
    const fb = q.querySelector('.fb');
    fb.className = 'fb ' + (ok ? 'ok' : 'no');
    const fp = firstPos(key);
    fb.textContent = (ok ? '✓ ' : '✗ ') + `${key} ${inRange ? '在' : '不在'}${POS_NAMES[pos]}的开池范围里（约 ${share(pos)} 的牌）。` + (fp ? `这手牌从${POS_NAMES[fp]}开始就可以开池。` : '这手牌在哪个位置都不建议开池。');
    const n = Object.keys(answered).length;
    const right = Object.values(answered).filter(Boolean).length;
    el.querySelector('#q-score').textContent = `已答 ${n}/${QS.length}，第一次就答对 ${right} 题。`;
    if (n === QS.length) api.markDone(3);
  };
}

function lesson4(el, api) {
  const unseenFlop = 47, unseenTurn = 46;
  const one = (o, n) => o / n;
  const two = (o) => 1 - ((unseenFlop - o) / unseenFlop) * ((unseenTurn - o) / unseenTurn);
  const OUTS = [['同花听牌', 9], ['两头顺子听牌', 8], ['卡顺听牌', 4]];
  const SC = [
    { hole: 'Ah Qh', board: 'Kh 7h 2c', pot: 100, bet: 50, villain: 'AK, KQ, KJ, KT, K9s', vdesc: '顶对一类的牌', note: '9 张红心补同花，A 也可能让你赢' },
    { hole: '9c 8c', board: 'Ad Ks 3c', pot: 100, bet: 100, villain: 'AQ, AJ, AT, KQ, KJ', vdesc: '一对 A 或一对 K', note: '你没有对子也没有像样的听牌' },
    { hole: 'Js Ts', board: 'Qd 9c 2h 5c', pot: 100, bet: 100, villain: 'AQ, KQ, QTs', vdesc: '一对 Q', note: 'K 或 8 都能成顺子，8 张补牌，只剩河牌一张' },
    { hole: 'Js Ts', board: 'Qd 9c 2h 5c', pot: 100, bet: 20, villain: 'AQ, KQ, QTs', vdesc: '一对 Q', note: '同样是 8 张补牌，但这次对手只下了一小注' },
  ];
  for (const s of SC) {
    s.need = s.bet / (s.pot + s.bet * 2);
    s.eq = equityVsRanges({ hole: parseCards(s.hole), board: parseCards(s.board), opponents: [{ weights: parseRange(s.villain) }], trials: 6000 }).equity;
  }
  el.innerHTML = `<h1>底池赔率</h1>
    <p>对手下注后，你要决定跟不跟。关键是：你要花的钱，和能赢回来的钱，比例划不划算。</p>
    <p style="font:700 20px/1.4 'Noto Serif SC',serif">需要的胜率 = 跟注额 ÷ 跟注后的底池</p>
    <p>例：底池 100，对手下注 50。你跟 50 后底池 = 100 + 50 + 50 = 200，需要的胜率 = 50 ÷ 200 = 25%。只要你赢的机会超过 25%，长期来看跟注就是赚的。</p>
    <div class="calc"><label class="field">底池（对手下注前）<input type="number" id="c-pot" value="100" min="0"></label>
      <label class="field">对手下注<input type="number" id="c-bet" value="50" min="1"></label>
      <div><div class="muted">需要的胜率</div><div class="out" id="c-out">25%</div></div></div>
    <h3>怎么估计自己的胜率：数补牌</h3>
    <p>听牌时，能让你成牌的剩余牌叫<b>补牌</b>。速算法：只看下一张牌时，胜率约等于补牌数 × 2%；翻牌后全下、能看完两张牌时，约等于补牌数 × 4%。下面是精确值：</p>
    <div class="ranks">${OUTS.map(([n, o]) => `<div class="rank-row"><span class="no">${o}</span><b>${n}</b><span></span><span class="d">翻牌后看下一张 ${pct(one(o, unseenFlop), 1)}；看完两张 ${pct(two(o), 1)}；转牌后看河牌 ${pct(one(o, unseenTurn), 1)}</span></div>`).join('')}</div>
    <h3>练习：跟还是弃？</h3>
    <div class="quiz">${SC.map((s, i) => `<div class="q" data-q="${i}">
      <div class="hands"><div class="hand"><span class="muted">你的底牌</span><div class="cards">${cards(s.hole, api)}</div></div>
      <div class="hand"><span class="muted">公共牌</span><div class="cards">${cards(s.board, api)}</div></div></div>
      <div>底池 ${s.pot}，对手下注 <b>${s.bet}</b>。对手多半拿着${s.vdesc}。</div>
      <div class="opts" style="margin-top:8px"><button class="btn ghost" data-ans="call">跟注 ${s.bet}</button><button class="btn ghost" data-ans="fold">弃牌</button></div>
      <div class="fb" aria-live="polite"></div></div>`).join('')}</div>
    <p id="q-score" class="muted" aria-live="polite"></p>`;
  const upd = () => {
    const p = +el.querySelector('#c-pot').value || 0, b = +el.querySelector('#c-bet').value || 0;
    el.querySelector('#c-out').textContent = b > 0 ? pct(b / (p + 2 * b), 1) : '—';
  };
  el.oninput = upd;
  const answered = {};
  el.onclick = (e) => {
    const b = e.target.closest('[data-ans]');
    if (!b) return;
    const q = b.closest('.q');
    const i = +q.dataset.q;
    const s = SC[i];
    const right = s.eq >= s.need ? 'call' : 'fold';
    const ok = b.dataset.ans === right;
    if (!(i in answered)) answered[i] = ok;
    const fb = q.querySelector('.fb');
    fb.className = 'fb ' + (ok ? 'ok' : 'no');
    fb.textContent = (ok ? '✓ ' : '✗ ') + `跟 ${s.bet} 后底池 ${s.pot + 2 * s.bet}，需要 ${pct(s.need)} 胜率。${s.note}，模拟出你的胜率约 ${pct(s.eq)}，所以应该${right === 'call' ? '跟注' : '弃牌'}。`;
    const n = Object.keys(answered).length;
    el.querySelector('#q-score').textContent = `已答 ${n}/${SC.length}，第一次就答对 ${Object.values(answered).filter(Boolean).length} 题。`;
    if (n === SC.length) api.markDone(4);
  };
}

function lesson5(el, api) {
  el.innerHTML = `<h1>实战练习</h1>
    <p>现在和两个简单的机器人打真正的牌局：<b>石头</b>（紧弱型，只玩超强的牌）和<b>小美</b>（跟注站，什么牌都爱跟）。</p>
    <p>右边的<b>助手</b>会在每次轮到你时给出建议：你的胜率、需要的胜率、推荐的动作和理由。建议的按钮会有一圈亮边。助手面板里可以改成"点一下再看"，先自己想、再对答案。</p>
    <p>每手结束后，牌局记录下方会显示「复盘」：你每一步打得怎么样（评级和更好的打法），以及对手每一步是怎么想的。点「复盘这手」可以一步步回看，打得不好的那一步还能「再试一次」。这是学打法最快的方式。</p>
    <p class="muted">对付这两种对手的小提示：石头一加注通常是真有大牌，别轻易跟；小美很少弃牌，拿到好牌就多下注，别对她诈唬。</p>
    <div class="big-start"><button class="btn primary" id="l5-go">开始实战</button></div>`;
  el.onclick = (e) => { if (e.target.id === 'l5-go') api.startPractice(); };
}

// “战绩”页：几个大数字、累计输赢曲线、每局决策准确率、打牌习惯、按位置、摊牌时对上各风格、最近的对局。
// 图都是手写的 SVG / HTML，按容器实际宽度画（不拉伸文字），窗口变了就重画。
import { STYLES } from '../ai/strategy.js';
import { POS_NAMES } from '../ai/ranges.js';
import { POS_KEYS } from '../stats/record.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x) => (x == null ? '—' : Math.round(x * 100) + '%');
// 带正负号的大盲数（用真正的减号）
export const sbb = (x, d = Math.abs(x) >= 100 ? 0 : 1) => {
  if (x == null) return '—';
  const r = Number(Math.abs(x).toFixed(d));
  return r === 0 ? '0' : (x > 0 ? '+' : '−') + r.toFixed(d);
};
const when = (t) => {
  const d = new Date(t);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
// 手数太少时“每 100 手”会被一两手放大成几千，先显示总输赢
export const PER100_MIN = 50;
const STYLE_NAME = (k) => (k === 'random' ? '随机（未揭晓）' : STYLES[k]?.name || '未知');

function whereText(where, warn, offline) {
  let w;
  if (where.kind === 'sqlite') {
    const f = where.store;
    w = f && f.kind === 'json'
      ? `存在你电脑上的文件 <code>${esc(f.file)}</code>（你的 Node 版本没有自带 SQLite，升级到 22.13 以上会改用 SQLite 数据库）。`
      : `存在你电脑上的 SQLite 数据库 <code>${esc(f?.file || 'data/stats.db')}</code>，只在本机。`;
  } else if (where.kind === 'claude') {
    w = '存在 claude.ai 上你自己的私有数据库里：只有你能读，换设备打开这个页面也在。';
  } else if (where.persistent) {
    w = '存在这个浏览器里：清除浏览器数据会丢，换设备也看不到。想存进数据库，可以用 <code>npm start</code> 在本地运行，或者在 claude.ai 上打开。';
  } else {
    w = '这种打开方式（比如无痕模式）不能保存，关掉页面战绩就没了。';
  }
  const note = offline
    ? `<p class="st-warn" role="status">暂时连不上数据库（${esc(warn || '')}）。下面是这个浏览器里还没传上去的记录，连上后会自动补传。</p>`
    : warn ? `<p class="st-warn" role="status">${esc(warn)}</p>` : '';
  return `<p class="st-where">${w}</p>${note}`;
}

function tile(label, value, sub) {
  return `<div class="st-tile"><span class="st-label">${label}</span><b class="st-value">${value}</b><span class="st-sub">${sub}</span></div>`;
}

export function statsHTML(s, { where, warn, offline, lessons }) {
  const head = `<header class="st-head"><div><h1>我的战绩</h1>${whereText(where, warn, offline)}</div>
    <div class="st-tools"><span class="st-lessons">新手教程 ${lessons.done}/${lessons.total} 课</span>${s.hands ? '<button class="btn ghost small" id="st-clear">清空战绩</button>' : ''}</div></header>`;
  if (!s.hands) {
    return head + `<div class="st-empty card-panel"><p>还没有战绩。去对局打几手，打完的每一手都会记在这里：胜率、每百手赢多少、决策准确率的变化。</p>
      <p class="st-sub">新手教程里的演示手不算；教程第 5 课的实战练习算。</p><button class="btn primary" id="st-go">去对局</button></div>`;
  }
  const m = s.matches;
  const tiles = `<div class="st-tiles">
    ${tile('打了多少手', s.hands, m.played ? `打完 ${m.played} 局：赢 ${m.won} 局，输 ${m.lost} 局` : '还没有打完的一局')}
    ${tile('胜率', pct(s.winRate), `赢到筹码的手占 ${s.won}/${s.hands}。大部分手弃牌是正常的`)}
    ${s.hands >= PER100_MIN
      ? tile('每 100 手', sbb(s.bb100) + '<small>个大盲</small>', '比胜率更说明问题：正数就是在赢。但要打很多手才准，几百手里运气占大头')
      : tile('总输赢', sbb(s.netBB) + '<small>个大盲</small>', `打满 ${PER100_MIN} 手后改成“每 100 手”的平均，比胜率更说明问题`)}
    ${tile('决策准确率', pct(s.accuracy == null ? null : s.accuracy / 100), s.decisions ? `复盘给 ${s.decisions} 步打分的平均，${s.mistakes} 处失误` : '你自己做的决定才打分')}
  </div>`;

  const curve = `<section class="card-panel st-card"><header><h2>累计输赢</h2><span class="st-sub">单位：大盲。往上走就是在赢</span></header>
    <div class="st-chart" id="st-curve" data-kind="curve"></div></section>`;
  const acc = s.accTrend.length
    ? `<section class="card-panel st-card"><header><h2>每局决策准确率</h2><span class="st-sub">按时间先后，最近 ${Math.min(20, s.accTrend.length)} 局。看是不是越打越好</span></header>
      <div class="st-chart" id="st-acc" data-kind="acc"></div></section>`
    : '';

  const meter = (name, help, v, base, band) => `<div class="st-meter">
      <div class="st-mname"><b>${name}</b><span class="st-sub">${help}</span></div>
      <div class="st-track" role="img" aria-label="${name} ${pct(v)}${band ? `，参考区间 ${band[0]}%–${band[1]}%` : ''}">${v ? `<i class="st-fill" style="width:${Math.max(1, v * 100)}%"></i>` : ''}${band ? `<i class="st-band" style="left:${band[0]}%;width:${band[1] - band[0]}%"></i>` : ''}</div>
      <span class="st-mval">${pct(v)}<small>${base}</small></span></div>`;
  const habits = `<section class="card-panel st-card"><header><h2>打牌习惯</h2></header>
    ${meter('入池率', '翻牌前主动放钱进底池（跟注或加注；大盲白看不算）', s.vpip, `${s.vpipBase} 手`, [19, 25])}
    ${meter('翻牌前加注率', '翻牌前加注的比例，一般比入池率低几个点', s.pfr, `${s.vpipBase} 手`)}
    ${meter('摊牌率', '看到翻牌之后，一路打到摊牌的比例', s.wtsd, `${s.flops} 次`)}
    ${meter('摊牌胜率', '打到摊牌时赢下筹码的比例', s.wsd, `${s.showdowns} 次`)}
    <p class="st-note"><i class="st-band-key"></i>浅色区间是 6 人桌上常见稳健打法的入池率（约 19%–25%，来自扑克统计软件玩家的经验数据）。人越少应该玩得越松，单挑时高得多是正常的。只打了几十手时，这些比例波动很大。</p>
  </section>`;

  const per100 = s.hands >= PER100_MIN;
  const posVal = (p) => (per100 ? p.bb100 : p.netBB);
  const maxAbs = Math.max(1e-9, ...POS_KEYS.map((k) => Math.abs(posVal(s.pos[k]) || 0)));
  const posRows = POS_KEYS.filter((k) => s.pos[k].n).map((k) => {
    const p = s.pos[k];
    const v = posVal(p);
    const w = (Math.abs(v) / maxAbs) * 50;
    const side = v >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
    return `<div class="st-pos" tabindex="0" data-tip-v="${esc(sbb(p.netBB))} 个大盲" data-tip-l="${esc(POS_NAMES[k])} · ${p.n} 手的总输赢">
      <span class="st-pname">${POS_NAMES[k]}<small>${p.n} 手</small></span>
      <span class="st-dtrack"><i class="st-dbar ${v >= 0 ? 'up' : 'down'}" style="${side}"></i></span>
      <span class="st-pval">${sbb(v)}</span></div>`;
  }).join('');
  const pos = `<section class="card-panel st-card"><header><h2>按位置</h2><span class="st-sub">${per100 ? '每 100 手赢多少个大盲' : `在各个位置一共输赢多少个大盲（打满 ${PER100_MIN} 手后改成每 100 手的平均）`}。越靠后行动（按钮位）通常越赚，大小盲通常是负的</span></header>
    <div class="st-pos-list">${posRows}</div></section>`;

  const vsKeys = [...Object.keys(STYLES), 'random'].filter((k) => s.vs[k]);
  const vsRows = vsKeys.map((k) => {
    const v = s.vs[k];
    const seg = (n, cls) => (n ? `<i class="${cls}" style="flex:${n}"></i>` : '');
    return `<div class="st-vs" tabindex="0" data-tip-v="${pct(v.win / v.n)}" data-tip-l="对上${esc(STYLE_NAME(k))}的摊牌胜率">
      <span class="st-pname">${esc(STYLE_NAME(k))}</span>
      <span class="st-seg" aria-hidden="true">${seg(v.win, 'up')}${seg(v.tie, 'tie')}${seg(v.lose, 'down')}</span>
      <span class="st-vtext">赢 ${v.win} · ${v.tie ? `平 ${v.tie} · ` : ''}输 ${v.lose}</span></div>`;
  }).join('');
  const vs = vsRows
    ? `<section class="card-panel st-card"><header><h2>摊牌时对上各风格</h2><span class="st-legend"><i class="up"></i>赢<i class="tie"></i>平<i class="down"></i>输</span></header>
      <p class="st-sub">摊牌时桌上有这种对手，你这手的结果（同一手有几种对手，各算一次）</p><div class="st-vs-list">${vsRows}</div></section>`
    : '';

  const games = s.games.slice(0, 30).map((g, i) => {
    const opps = g.opps.map((o) => `${esc(o.name)}<small>（${o.brain === 'human' ? '朋友' : esc(STYLE_NAME(o.style)) + (o.brain && o.brain !== 'rule' ? ' · 模型' : '')}）</small>`).join('、') || '—';
    const res = g.result === 'win' ? '<span class="tag up">赢</span>' : g.result === 'lose' ? '<span class="tag down">输</span>' : g.mode === 'online' ? '<span class="tag">现金桌</span>' : '<span class="tag">没打完</span>';
    return `<tr><td class="st-when">${when(g.t0)}${g.mode === 'practice' ? '<small>教程练习</small>' : g.mode === 'online' ? '<small>联机</small>' : ''}</td><td class="st-opps">${opps}</td><td class="num" data-l="手数">${g.hands}</td><td class="st-res">${res}</td>
      <td class="num" data-l="输赢">${sbb(g.netBB)}</td><td class="num" data-l="准确率">${g.acc == null ? '—' : Math.round(g.acc) + '%'}</td></tr>`;
  }).join('');
  const gameTable = `<section class="card-panel st-card st-wide"><header><h2>最近的对局</h2>${s.games.length > 30 ? `<span class="st-sub">共 ${s.games.length} 局，显示最近 30 局</span>` : ''}</header>
    <div class="st-scroll"><table class="st-table st-cards"><thead><tr><th>开始</th><th>对手</th><th class="num">手数</th><th>结果</th><th class="num">输赢（大盲）</th><th class="num">准确率</th></tr></thead>
    <tbody>${games}</tbody></table></div></section>`;

  return head + tiles + `<div class="st-grid">${curve}${acc}${habits}${pos}${vs}</div>` + gameTable;
}

// 最近 100 手的明细（累计曲线的表格版）
export function handsTableHTML(hands) {
  const rows = hands.slice(-100).reverse().map((h) => `<tr><td class="st-when">${when(h.t)}</td><td data-l="位置">${POS_NAMES[h.pos] || '—'}</td>
    <td class="num" data-l="输赢">${sbb(h.net / h.bb)}</td><td>${h.sd ? (h.sdWon ? '摊牌赢' : '摊牌输') : h.flop ? '看了翻牌' : h.vpip ? '翻前结束' : '没入池'}</td>
    <td class="num" data-l="决策得分">${h.dn ? Math.round(h.ds / h.dn) + '%' : '—'}</td></tr>`).join('');
  return `<details class="card-panel st-card st-wide st-hands"><summary>最近 ${Math.min(100, hands.length)} 手的明细</summary>
    <div class="st-scroll"><table class="st-table st-cards"><thead><tr><th>时间</th><th>位置</th><th class="num">输赢（大盲）</th><th>这手</th><th class="num">决策得分</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

// ---------- 图 ----------
function niceTicks(lo, hi, count = 4) {
  if (lo === hi) { lo -= 1; hi += 1; }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw);
  const a = Math.floor(lo / step) * step;
  const b = Math.ceil(hi / step) * step;
  const out = [];
  for (let v = a; v <= b + step / 2; v += step) out.push(Number(v.toFixed(6)));
  return out;
}
const fmtTick = (v) => (v === 0 ? '0' : (v < 0 ? '−' : '') + Number(Math.abs(v).toFixed(1)));

// 返回 { html, X, Y }：悬停时用同一套坐标
function curveSVG(cum, W) {
  const H = 220, L = 46, R = 58, T = 14, B = 28;
  const curve = [0, ...cum]; // 第 0 个点是开局前
  const n = curve.length;
  const ticks = niceTicks(Math.min(0, ...curve), Math.max(0, ...curve));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = (i) => L + (n === 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const pts = curve.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`);
  const grid = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" class="${t === 0 ? 'zero' : 'grid'}"/><text x="${L - 8}" y="${Y(t) + 4}" class="tick" text-anchor="end">${fmtTick(t)}</text>`).join('');
  const area = `M${X(0)},${Y(0)} L${pts.join(' L')} L${X(n - 1)},${Y(0)} Z`;
  const last = curve[n - 1];
  const xl = `<text x="${X(0)}" y="${H - 8}" class="tick">开始</text><text x="${X(n - 1)}" y="${H - 8}" class="tick" text-anchor="end">第 ${n - 1} 手</text>`;
  const html = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" tabindex="0" role="img" aria-label="累计输赢曲线：${n - 1} 手，现在 ${sbb(last)} 个大盲。用左右方向键逐手查看">
    ${grid}<path d="${area}" class="wash"/><polyline points="${pts.join(' ')}" class="line"/>
    <circle cx="${X(n - 1)}" cy="${Y(last)}" r="4" class="dot"/><text x="${X(n - 1) + 9}" y="${Y(last) + 4}" class="end">${sbb(last)}</text>
    ${xl}<g class="cross" hidden><line class="hair" y1="${T}" y2="${H - B}"/><circle r="4" class="dot"/></g></svg>`;
  return { html, X, Y };
}

function accSVG(trend, avg, W) {
  const H = 190, L = 40, R = avg == null ? 16 : 52, T = 18, B = 28; // 右边留出平均线的标注，不和最后一根柱子的数字挤在一起
  const list = trend.slice(-20);
  const n = list.length;
  const band = (W - L - R) / n;
  const bw = Math.min(24, band * 0.6);
  const Y = (v) => T + (1 - v / 100) * (H - T - B);
  const grid = [0, 50, 100].map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" class="grid"/><text x="${L - 8}" y="${Y(t) + 4}" class="tick" text-anchor="end">${t}%</text>`).join('');
  const first = trend.length - n;
  const cols = list.map((g, i) => {
    const x = L + band * i + (band - bw) / 2;
    const y = Y(g.acc), h = Math.max(0, Y(0) - y), r = Math.min(4, h, bw / 2);
    const d = `M${x},${Y(0)} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${Y(0)} Z`;
    return `<g class="col" data-i="${i}" data-tip-v="${Math.round(g.acc)}%" data-tip-l="第 ${first + i + 1} 局 · ${when(g.t0)} · ${g.dn} 步"><rect x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}" class="hit"/><path d="${d}" class="bar"/></g>`;
  }).join('');
  const lastG = list[n - 1];
  const lx = L + band * (n - 1) + band / 2;
  const ref = avg == null ? '' : `<line x1="${L}" x2="${W - R}" y1="${Y(avg)}" y2="${Y(avg)}" class="ref"/><text x="${W - R + 6}" y="${Y(avg) - 3}" class="tick">平均</text><text x="${W - R + 6}" y="${Y(avg) + 11}" class="tick">${Math.round(avg)}%</text>`;
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" tabindex="0" role="img" aria-label="每局决策准确率，最近 ${n} 局，最近一局 ${Math.round(lastG.acc)}%。用左右方向键逐局查看">
    ${grid}${cols}${ref}<text x="${lx}" y="${Y(lastG.acc) - 6}" class="end" text-anchor="middle">${Math.round(lastG.acc)}%</text>
    <text x="${L}" y="${H - 8}" class="tick">较早</text><text x="${L + band * n}" y="${H - 8}" class="tick" text-anchor="end">最近</text></svg>`;
}

// 画图并接上悬停提示；返回一个“窗口变了就重画”的清理函数
export function mountCharts(root, s) {
  const tip = document.createElement('div');
  tip.className = 'st-tip';
  tip.hidden = true;
  tip.setAttribute('role', 'status');
  root.appendChild(tip);
  const show = (host, x, y, v, l) => {
    tip.replaceChildren();
    const b = document.createElement('b');
    b.textContent = v;
    const sp = document.createElement('span');
    sp.textContent = l;
    tip.append(b, sp);
    tip.hidden = false;
    const r = root.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = Math.max(4, Math.min(r.width - w - 4, x - r.left - w / 2)) + 'px';
    // 上面放不下（会盖住卡片标题）就放到点的下面
    const hostTop = host.getBoundingClientRect().top - r.top;
    let top = y - r.top - tip.offsetHeight - 10;
    if (top < hostTop) top = y - r.top + 14;
    tip.style.top = top + 'px';
  };
  const hide = () => (tip.hidden = true);

  const draw = () => {
    const c = root.querySelector('#st-curve');
    if (c) {
      const g = curveSVG(s.curve, Math.max(280, c.clientWidth));
      c.innerHTML = g.html;
      const svg = c.querySelector('svg');
      const pts = [0, ...s.curve];
      const n = pts.length;
      const cross = svg.querySelector('.cross');
      let cur = n - 1;
      const at = (i) => {
        cur = Math.max(0, Math.min(n - 1, i));
        const x = g.X(cur);
        const y = g.Y(pts[cur]);
        cross.hidden = false;
        cross.querySelector('line').setAttribute('x1', x);
        cross.querySelector('line').setAttribute('x2', x);
        cross.querySelector('circle').setAttribute('cx', x);
        cross.querySelector('circle').setAttribute('cy', y);
        const b = svg.getBoundingClientRect();
        if (!cur) return show(c, b.left + x, b.top + y, '0', '开始');
        show(c, b.left + x, b.top + y, sbb(pts[cur]) + ' 个大盲', `第 ${cur} 手后 · 这一手 ${sbb(pts[cur] - pts[cur - 1])}`);
      };
      svg.addEventListener('pointermove', (e) => {
        const b = svg.getBoundingClientRect();
        const x0 = g.X(0), x1 = g.X(n - 1);
        at(Math.round(((e.clientX - b.left - x0) / (x1 - x0)) * (n - 1)));
      });
      svg.addEventListener('pointerleave', () => { cross.hidden = true; hide(); });
      svg.addEventListener('blur', () => { cross.hidden = true; hide(); });
      svg.addEventListener('focus', () => at(cur));
      svg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); at(cur + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1)); }
      });
    }
    const a = root.querySelector('#st-acc');
    if (a) {
      const avg = s.accuracy;
      a.innerHTML = accSVG(s.accTrend, avg, Math.max(280, a.clientWidth));
      const svg = a.querySelector('svg');
      const cols = [...svg.querySelectorAll('.col')];
      let cur = cols.length - 1;
      const pick = (i) => {
        cur = Math.max(0, Math.min(cols.length - 1, i));
        cols.forEach((g, k) => g.classList.toggle('on', k === cur));
        const r = cols[cur].querySelector('.bar').getBoundingClientRect();
        show(a, r.left + r.width / 2, r.top, cols[cur].dataset.tipV, cols[cur].dataset.tipL);
      };
      cols.forEach((g, i) => g.addEventListener('pointerenter', () => pick(i)));
      svg.addEventListener('pointerleave', () => { cols.forEach((g) => g.classList.remove('on')); hide(); });
      svg.addEventListener('focus', () => pick(cur));
      svg.addEventListener('blur', () => { cols.forEach((g) => g.classList.remove('on')); hide(); });
      svg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); pick(cur + (e.key === 'ArrowLeft' ? -1 : 1)); }
      });
    }
  };
  draw();
  // 位置、风格这几行：数字都写在行里，提示只补充总数
  for (const el of root.querySelectorAll('.st-pos, .st-vs')) {
    const on = () => { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top, el.dataset.tipV, el.dataset.tipL); };
    el.addEventListener('pointerenter', on);
    el.addEventListener('focus', on);
    el.addEventListener('pointerleave', hide);
    el.addEventListener('blur', hide);
  }
  let w = root.clientWidth;
  let timer = 0;
  const ro = window.ResizeObserver
    ? new ResizeObserver(() => {
        if (root.clientWidth === w) return;
        w = root.clientWidth;
        clearTimeout(timer);
        timer = setTimeout(() => { hide(); draw(); }, 120);
      })
    : null;
  ro?.observe(root);
  return () => { ro?.disconnect(); tip.remove(); };
}

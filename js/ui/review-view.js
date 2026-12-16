// 牌局复盘的界面：总览（准确率、关键时刻、每一手）和逐步复盘（每一步的评分、更好的打法、再试一次）
import { GRADES, GRADE_ORDER, RETRY, grade, summarize, handVerdict } from '../ai/review.js';
import { actionLabel } from '../ai/strategy.js';
import { STREET_NAMES } from '../engine/game.js';

// 国际象棋常用的注释符号
export const ICON = { great: '!!', best: '★', good: '✓', missed: '↑', inaccuracy: '?!', mistake: '?', blunder: '??' };

export function badge(r) {
  return `<span class="gr ${r.grade}"><i aria-hidden="true">${ICON[r.grade]}</i>${GRADES[r.grade].name}</span>`;
}

const pct = (x) => Math.round(x) + '';
function bbText(x) {
  return (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10) + ' 个大盲';
}

// 再试一次时给出的选项：弃牌/过牌/跟注，加上两三个常见的加注大小
export function retryOptions(spot) {
  const la = spot.la;
  const out = [];
  if (!la.canCheck) out.push({ type: 'fold' });
  out.push(la.canCheck ? { type: 'check' } : { type: 'call' });
  if (la.canRaise) {
    const unit = Math.max(1, spot.bb / 2);
    const clamp = (x) => Math.max(la.minTo, Math.min(la.maxTo, Math.round(x / unit) * unit));
    const sizes = [];
    const add = (x) => { if (!sizes.some((y) => Math.abs(y - x) <= Math.max(unit, x * 0.12))) sizes.push(x); };
    if (spot.adv.action.type === 'raise') add(spot.adv.action.amount);
    if (spot.stage === 'preflop') add(clamp(spot.preLevel === 0 ? (2.5 + spot.limpers) * spot.bb : la.currentBet * 3));
    else {
      add(clamp(la.isBet ? la.pot * 0.5 : la.currentBet + (la.pot + la.toCall) * 0.5));
      add(clamp(la.isBet ? la.pot : la.currentBet + la.pot + la.toCall));
    }
    add(la.maxTo);
    sizes.sort((a, b) => a - b);
    // 最多 3 个：保留助手的大小和全下
    while (sizes.length > 3) {
      const i = sizes.findIndex((x) => x !== spot.adv.action.amount && x !== la.maxTo);
      sizes.splice(i, 1);
    }
    for (const amount of sizes) out.push({ type: 'raise', amount });
  }
  return out;
}

// 所有步按时间顺序排成一列，方便上一步/下一步
export function flatSteps(history) {
  const out = [];
  history.forEach((h, hi) => h.decisions.forEach((_, di) => out.push([hi, di])));
  return out;
}

// R：{ mode: 'summary'|'step', hi, di, reveal, tries: [{action, result}], explain: {text, busy} }
// opts：{ cardHtml, esc, canExplain(hi, di) }
export function renderReview(history, R, opts) {
  if (!history.length) {
    return `<div class="rv-top"><b>牌局复盘</b><button class="btn ghost small" data-rv="close" aria-label="关闭复盘">关闭</button></div>
      <p class="muted">还没有可以复盘的决策。打几手牌之后再来。</p>`;
  }
  return R.mode === 'step' ? stepView(history, R, opts) : summaryView(history, opts);
}

function summaryView(history, { esc }) {
  const s = summarize(history);
  const counts = GRADE_ORDER.filter((g) => s.counts[g])
    .map((g) => `<span class="gr ${g}"><i aria-hidden="true">${ICON[g]}</i>${GRADES[g].name} ${s.counts[g]}</span>`)
    .join('');
  const moments = s.moments
    .map((m) => {
      const h = history[m.hi];
      const d = h.decisions[m.di];
      return `<li><button data-rv="go:${m.hi}:${m.di}">${badge(d.result)}<span>第 ${h.handNo} 手 · ${STREET_NAMES[d.spot.stage]} · 你：${esc(d.result.label)}</span><small>${esc(d.result.title)}</small></button></li>`;
    })
    .join('');
  const hands = s.hands
    .map((x, hi) => {
      const net = x.net > 0 ? `<span class="net up">+${x.net}</span>` : x.net < 0 ? `<span class="net down">${x.net}</span>` : '<span class="net">±0</span>';
      return `<li><button data-rv="go:${hi}:0"><span>第 ${x.handNo} 手</span>${net}<span class="acc">准确率 ${x.accuracy == null ? '—' : pct(x.accuracy)}</span>${x.verdict ? `<small>${esc(x.verdict)}</small>` : ''}</button></li>`;
    })
    .join('');
  return `<div class="rv-top"><b>牌局复盘</b><button class="btn ghost small" data-rv="close" aria-label="关闭复盘">关闭</button></div>
    <div class="rv-sum">
      <div class="rv-acc"><b>${pct(s.accuracy)}</b><small>准确率</small></div>
      <div><div class="rv-counts">${counts}</div>
      <p class="muted">最近 ${history.length} 手、${s.n} 步决策。${s.lostBB >= 0.5 ? `按估算，跟注和弃牌的选择上一共少赢约 ${bbText(s.lostBB)}（加注、开池的问题没有折算成数字）。` : ''}</p></div>
    </div>
    <h3>关键时刻</h3>
    ${moments ? `<ol class="rv-moments">${moments}</ol>` : '<p class="muted">没有明显的失误，也没有特别出彩的一步：打得很稳。</p>'}
    <h3>每一手</h3>
    <ul class="rv-hands">${hands}</ul>
    <p class="muted small">评分方法：用和助手同一套估算（按对手的动作推测他们的牌，模拟胜率，再和底池赔率比较），估算每个选择平均多赢或少赢多少，换算成准确率。对手的牌是推测的，分数是参考，不是标准答案。复盘看的是决策，不看结果：打对了也可能输，打错了也可能赢。</p>`;
}

function stepView(history, R, { cardHtml, esc, canExplain, explainName }) {
  const h = history[R.hi];
  const d = h.decisions[R.di];
  const s = d.spot;
  const r = d.result;
  const steps = flatSteps(history);
  const idx = steps.findIndex(([a, b]) => a === R.hi && b === R.di);
  const la = s.la;
  const board = [0, 1, 2, 3, 4].map((i) => cardHtml(s.board[i], 'sm')).join('');
  const facts = [`底池 ${la.pot}`, la.toCall ? `要跟 ${la.callAmount}${la.callIsAllIn ? '（全下）' : ''}` : '没人下注', `对手 ${s.n} 人`, `有效筹码约 ${Math.round(s.stackBB)} 个大盲`];
  const canRetry = RETRY.has(r.grade);
  const reveal = !canRetry || R.reveal;
  const last = R.di === h.decisions.length - 1;

  let retry = '';
  if (canRetry) {
    const tried = R.tries.map((t) => `<div class="rv-try ${t.result.score >= 90 ? 'ok' : 'no'}">${t.result.score >= 90 ? '✓ 对了！' : '✗ 还不够好。'}你选了「${esc(t.result.label)}」${badge(t.result)}<span>${esc(t.result.title)}</span></div>`).join('');
    const solved = R.tries.some((t) => t.result.score >= 90);
    // 原来的选择和已经试过的选项不能再点
    const same = (x, y) => x.type === y.type && (x.type !== 'raise' || x.amount === y.amount);
    const opts = solved ? '' : retryOptions(s)
      .map((a, i) => {
        const orig = same(a, d.action);
        const used = orig || R.tries.some((t) => same(t.action, a));
        return `<button class="btn small ${a.type === 'fold' ? 'fold' : a.type === 'raise' ? 'raise' : 'call'}" data-rv="try:${i}" ${used ? 'disabled' : ''}>${esc(actionLabel(a, la))}${orig ? '（原来的选择）' : ''}</button>`;
      })
      .join('');
    retry = `<div class="rv-retry">
      ${R.trying || R.tries.length ? `<p>${solved ? '' : '回到这一步，你会怎么打？'}</p>${tried}${opts ? `<div class="rv-opts">${opts}</div>` : ''}` : `<p>${reveal ? '看完解析，再选一次练练手？' : '这一步有更好的打法。先别看答案，自己再选一次？'}</p>`}
      <div class="rv-opts">${!R.trying && !R.tries.length ? '<button class="btn primary small" data-rv="retry">再试一次</button>' : ''}${reveal ? '' : '<button class="btn ghost small" data-rv="reveal">直接看解析</button>'}</div></div>`;
  }

  const analysis = reveal
    ? `${r.better ? `<div class="rv-better">更好的打法：<b>${esc(r.betterLabel)}</b>${r.lossBB != null && r.lossBB >= 0.1 ? ` · 估算少赢约 ${bbText(r.lossBB)}` : ''}</div>` : ''}
      <ul class="reasons">${r.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
    : '';
  const verdict = last ? handVerdict(h) : null;
  const ex = R.explain || {};

  return `<div class="rv-top"><button class="btn ghost small" data-rv="summary">← 总览</button><b>第 ${h.handNo} 手 · 第 ${R.di + 1}/${h.decisions.length} 步</b><button class="btn ghost small" data-rv="close" aria-label="关闭复盘">关闭</button></div>
    <div class="rv-spot">
      <div class="rv-street"><b>${STREET_NAMES[s.stage]}</b> · ${esc(s.posName)}${s.headsUp ? '（单挑）' : ''} · ${facts.join(' · ')}</div>
      <div class="rv-cards"><div><small>你的牌</small><div class="cards">${s.hole.map((c) => cardHtml(c, 'sm')).join('')}</div></div><div><small>公共牌</small><div class="cards">${board}</div></div></div>
      ${opps(s.opps, esc)}
    </div>
    <div class="rv-verdict g-${r.grade}">
      <div class="rv-move">你：<b>${esc(r.label)}</b>${badge(r)}</div>
      <h3>${esc(r.title)}</h3>
      ${analysis}
    </div>
    ${retry}
    ${reveal ? `<details class="notes"><summary>助手当时的完整分析（建议：${esc(s.adv.label)}）</summary><ul class="reasons">${s.adv.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    ${reveal && canExplain(R.hi, R.di) ? `<div class="explain"><button class="btn ghost small" data-rv="explain" ${ex.busy ? 'disabled' : ''}>${ex.busy ? '正在讲解…' : `请 ${esc(explainName)} 讲讲这一步`}</button></div>${ex.text ? `<div class="claude-out">${esc(ex.text)}</div>` : ''}` : ''}
    ${verdict ? `<p class="rv-hand-verdict">${esc(verdict)}</p>` : ''}
    <div class="rv-nav"><button class="btn ghost" data-rv="prev" ${idx <= 0 ? 'disabled' : ''}>← 上一步</button><span class="muted">${idx + 1} / ${steps.length}</span><button class="btn ghost" data-rv="next" ${idx >= steps.length - 1 ? 'disabled' : ''}>下一步 →</button></div>
    ${h.lines && h.lines.length ? `<details class="notes"><summary>第 ${h.handNo} 手的完整记录（${h.net > 0 ? '+' + h.net : h.net}）</summary><ul class="log">${h.lines.map((l) => `<li class="${l.k}">${esc(l.t)}</li>`).join('')}</ul></details>` : ''}`;
}

// 对手列表：还没表态的人合成一行
function opps(list, esc) {
  if (!list.length) return '';
  const quiet = list.filter((o) => o.desc.startsWith('还没表态'));
  const rows = list.filter((o) => !quiet.includes(o)).map((o) => `<li><b>${esc(o.name)}</b>：${esc(o.desc)}</li>`);
  if (quiet.length) rows.push(`<li><b>${quiet.map((o) => esc(o.name)).join('、')}</b>：还没表态</li>`);
  return `<ul class="rv-opps">${rows.join('')}</ul>`;
}

// 在复盘里重新选一次：返回打分结果
export function tryAgain(spot, i) {
  const a = retryOptions(spot)[i];
  return a ? { action: a, result: grade(spot, a) } : null;
}

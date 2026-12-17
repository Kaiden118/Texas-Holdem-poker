// 把牌局记录翻译成中文句子：界面的牌局记录、给大模型的提示词都用它
import { STREET_NAMES } from '../engine/game.js';
import { cardLabel } from '../engine/cards.js';
import { compareWhy } from '../engine/evaluator.js';

export function actText(e, name) {
  switch (e.a) {
    case 'fold': return `${name} 弃牌`;
    case 'check': return `${name} 过牌`;
    case 'call': return `${name} 跟注 ${e.amount}${e.allIn ? '（全下）' : ''}`;
    case 'bet': return `${name} 下注 ${e.to}${e.allIn ? '（全下）' : ''}`;
    case 'raise': return `${name} 加注到 ${e.to}${e.allIn ? '（全下）' : ''}`;
    default: return `${name} ${e.a}`;
  }
}

// nameOf：可选，界面里把自己显示成"你"
export function logLines(view, nameOf) {
  const nm = nameOf || ((s) => view.players[s].name);
  const lines = [];
  for (const e of view.log) {
    if (e.t === 'blind') lines.push({ kind: 'blind', text: `${nm(e.seat)} 下${e.kind === 'sb' ? '小' : '大'}盲 ${e.amount}` });
    else if (e.t === 'act') lines.push({ kind: 'act', seat: e.seat, text: actText(e, nm(e.seat)) });
    else if (e.t === 'street') lines.push({ kind: 'street', text: `—— ${STREET_NAMES[e.stage]}：${e.cards.map(cardLabel).join(' ')}` });
    else if (e.t === 'win') {
      const p = view.players[e.seat];
      lines.push({ kind: 'win', seat: e.seat, text: `${nm(e.seat)} 赢得 ${e.amount}${e.showdown && p.handName ? ' · ' + p.handName : ''}` });
    }
  }
  for (const text of showdownNotes(view, nm)) lines.push({ kind: 'why', text });
  return lines;
}

// 摊牌后每个底池为什么是这个结果：赢家和第二名比，平分就说为什么平分。重复的说明只保留一次。
// focus（默认是看这份视图的座位）参与了这个底池却没赢时，改成拿赢家和他比，让他知道自己输在哪
export function showdownNotes(view, nameOf, focus = view.viewer) {
  const r = view.results;
  if (view.stage !== 'complete' || !r || !r.showdown) return [];
  const nm = nameOf || ((s) => view.players[s].name);
  const score = (s) => view.players[s].handScore;
  const join = (seats) => seats.map(nm).reduce((a, b, i, all) => (i === 0 ? b : a + (i === all.length - 1 ? '和' : '、') + b), '');
  const seen = new Set();
  const out = [];
  r.pots.forEach((pot, k) => {
    if (!pot.winners || pot.eligible.length < 2 || pot.eligible.some((s) => score(s) == null)) return;
    let text;
    if (pot.winners.length > 1) {
      const w = pot.winners[0];
      text = compareWhy(score(w), score(w), { both: join(pot.winners), five: '各自最好的 5 张' });
    } else {
      const w = pot.winners[0];
      const rest = pot.eligible.filter((s) => s !== w);
      const ru = rest.includes(focus) ? focus : rest.reduce((a, b) => (score(b) > score(a) ? b : a));
      text = compareWhy(score(w), score(ru), { a: nm(w), b: nm(ru), both: `${nm(w)}和${nm(ru)}`, verb: '赢' });
    }
    if (seen.has(text)) return;
    seen.add(text);
    out.push(r.pots.length > 1 ? `${k ? `边池 ${k}` : '主池'}：${text}` : text);
  });
  return out;
}

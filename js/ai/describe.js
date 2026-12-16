// 把牌局记录翻译成中文句子：界面的牌局记录、给大模型的提示词都用它
import { STREET_NAMES } from '../engine/game.js';
import { cardLabel } from '../engine/cards.js';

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
  return lines;
}

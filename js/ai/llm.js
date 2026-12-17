// 大模型 / 外部 AI 接入。两条路：
//  1. 网页内置的 Claude：发布在 claude.ai 上时，用页面运行环境的 sample 能力（花的是看页面的人自己的 Claude 用量）；
//  2. 本地服务器（server/server.mjs）：由服务器拿着 API key 去调 Gemini、GPT、Codex、Claude、DeepSeek、本地模型或外部扑克 AI。
// 规则引擎始终是裁判：模型只给"意图"，非法动作由 normalizeAction 修正；任何失败都退回规则机器人。
import { legalActions, STREET_NAMES } from '../engine/game.js';
import { cardLabel } from '../engine/cards.js';
import { positions, POS_NAMES } from './ranges.js';
import { logLines } from './describe.js';
import { STYLES } from './strategy.js';

// ---------- 网页内置 Claude ----------
let samplePromise = null;
export function getSample() {
  if (!samplePromise) {
    samplePromise = (async () => {
      try {
        return (await window.claude?.use?.('sample')) || null;
      } catch {
        return null;
      }
    })();
  }
  return samplePromise;
}

// ---------- 本地服务器 ----------
let brainsPromise = null;
export function getServerBrains() {
  if (!brainsPromise) {
    brainsPromise = (async () => {
      // 只有项目自带的本地服务器会在页面里放这个标记；claude.ai、GitHub Pages 等地方没有服务器，不去探测
      if (window.claude || !document.querySelector('meta[name="holdem-server"]')) return null;
      try {
        const r = await fetch('api/brains', { headers: { accept: 'application/json' } });
        if (!r.ok) return null;
        const j = await r.json();
        return Array.isArray(j.brains) ? j.brains : null;
      } catch {
        return null; // 没有本地服务器（比如在 claude.ai 上打开）
      }
    })();
  }
  return brainsPromise;
}

async function serverPost(path, body, signal) {
  let r;
  try {
    r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    throw { code: e && e.name === 'AbortError' ? 'cancelled' : 'network', message: String(e && e.message) };
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw { code: j?.error?.code || 'upstream', message: j?.error?.message || 'HTTP ' + r.status };
  return j;
}

// 这一局里不再尝试的错误
const FATAL = new Set(['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed', 'session_expired', 'unavailable', 'auth', 'no_key', 'not_found', 'unknown_brain', 'bad_config']);
export const ERROR_TEXT = {
  not_granted: '你没有允许这个页面使用 Claude',
  sampling_disabled: '当前账号不能在页面里使用 Claude',
  rate_limited: '调用太频繁或额度到上限了',
  session_expired: '登录过期，请重新登录',
  cancelled: '已跳过',
  invalid_json: '模型的回答格式不对',
  refused: '模型拒绝了这次请求',
  unavailable: '这个查看方式下用不了 Claude',
  auth: 'API key 不对或没有权限',
  no_key: '服务器上没有设置这个模型的 API key',
  not_found: '模型名或接口地址不对',
  timeout: '模型超时',
  network: '连不上模型服务',
  unknown_brain: '服务器配置里没有这个模型',
};
export const isFatal = (code) => FATAL.has(code);

// ---------- 提示词 ----------
function tableText(view) {
  const pos = positions(view);
  const me = view.players[view.viewer];
  const la = legalActions(view);
  const lines = [];
  lines.push(`盲注 ${view.sb}/${view.bb}，当前阶段：${STREET_NAMES[view.stage]}。`);
  lines.push(`公共牌：${view.board.length ? view.board.map(cardLabel).join(' ') : '（还没发）'}`);
  lines.push(`底池（含本轮已下注）：${la ? la.pot : ''}`);
  lines.push('座位：');
  for (const p of view.players) {
    if (p.out) continue;
    const tag = [POS_NAMES[pos[p.seat]] || '', p.seat === view.viewer ? '（这是你）' : '', p.folded ? '已弃牌' : '', p.allIn ? '已全下' : '']
      .filter(Boolean).join(' ');
    lines.push(`- ${p.name}：${tag}，剩余筹码 ${p.chips}，本轮已下 ${p.bet}`);
  }
  lines.push(`你的底牌：${me.hole.map(cardLabel).join(' ')}`);
  lines.push('本手记录：');
  for (const l of logLines(view)) lines.push('  ' + l.text);
  return { text: lines.join('\n'), la };
}

function legalText(la) {
  const opts = [];
  if (la.canCheck) opts.push('"check"（过牌）');
  else opts.push('"fold"（弃牌）', `"call"（跟注 ${la.callAmount}${la.callIsAllIn ? '，全下' : ''}）`);
  if (la.canRaise) opts.push(`"raise"（${la.isBet ? '下注' : '加注'}，amount 是本轮你下注的总额，范围 ${la.minTo} 到 ${la.maxTo}，${la.maxTo} 表示全下）`);
  return opts.join('；');
}

export function decisionPrompt(view) {
  const { text, la } = tableText(view);
  const me = view.players[view.viewer];
  const st = STYLES[me.style];
  const persona = st ? `\n你的打法风格：${st.name}——${st.desc}。请按这个风格打，但别做明显亏钱的决定。\n` : '';
  return `你在一张无限注德州扑克牌桌上，用虚拟筹码和其他玩家对战，没有真钱。请像一位有经验、有个性的牌手那样做决定。${persona}

${text}

现在轮到你。可选动作：${legalText(la)}。

只回答一个 JSON 对象，不要其他文字，格式：
{"action": "fold|check|call|raise", "amount": 数字（只有 raise 需要）, "say": "一句不超过 20 个字的中文牌桌台词，不要透露你的底牌", "why": "一句话说明理由（摊牌后才会给对手看）"}`;
}

function clean(v) {
  if (!v || typeof v !== 'object') throw { code: 'invalid_json' };
  return {
    action: { type: String(v.action || '').toLowerCase(), amount: Number(v.amount) },
    say: typeof v.say === 'string' ? v.say.slice(0, 40) : '',
    why: typeof v.why === 'string' ? v.why.slice(0, 200) : '',
  };
}

// 大模型每一步最多想这么久，到点就放弃，这一步由规则代打（外部扑克 AI 不限，用 brains.json 里的 timeoutMs）
export const THINK_LIMIT_MS = 15000;

// 给一次调用限时：到点（timeout）或被跳过（cancelled）就立刻放弃，不等底层调用自己结束，并让它停下
export function timeLimit(run, { signal, ms = THINK_LIMIT_MS } = {}) {
  const ctrl = new AbortController();
  return new Promise((resolve, reject) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    const stop = (code) => { done(); reject({ code }); ctrl.abort(); };
    const onAbort = () => stop('cancelled');
    if (signal?.aborted) return stop('cancelled');
    timer = setTimeout(() => stop('timeout'), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    Promise.resolve().then(() => run(ctrl.signal)).then(resolve, reject).finally(done);
  });
}

// brain: 'page-claude' 或 'srv:<id>'。返回 { action, say, why }；失败时抛出 { code }
export function brainDecide(brain, view, { signal, tier = 'quick', ms } = {}) {
  return timeLimit((sig) => decideOnce(brain, view, sig, tier), { signal, ms });
}

async function decideOnce(brain, view, signal, tier) {
  if (brain === 'page-claude') {
    const sample = await getSample();
    if (!sample) throw { code: 'unavailable' };
    return clean(await sample.json(decisionPrompt(view), { signal, modelTier: tier, cache: false }));
  }
  if (String(brain).startsWith('srv:')) {
    const j = await serverPost('api/act', { brainId: brain.slice(4), prompt: decisionPrompt(view), view, legal: legalActions(view) }, signal);
    return clean(j);
  }
  throw { code: 'unknown_brain' };
}

// 开局时（用户点击"开始"）让网页内置 Claude 打个招呼：顺便触发授权弹窗
export async function llmGreeting() {
  const sample = await getSample();
  if (!sample) throw { code: 'unavailable' };
  const { text } = await sample('你作为一名牌手刚坐上一张德州扑克练习桌（虚拟筹码）。用一句不超过 18 个字的中文和大家打招呼，只输出这句话。', { modelTier: 'quick' });
  return text.trim().slice(0, 40);
}

function explainPrompt(view, advice) {
  const { text } = tableText(view);
  return `你是一位耐心的德州扑克教练，学生是新手。下面是学生当前的牌局（虚拟筹码练习）和程序算出的建议。

${text}

程序的分析：
${advice.reasons.map((r) => '- ' + r).join('\n')}
程序建议：${advice.label}

请用中文、大白话，在 200 字以内：
1. 说清楚这一步该怎么想（牌力、对手可能的牌、底池赔率、位置）；
2. 说你是否同意程序的建议，不同意就说出你的做法和理由；
3. 最后给一条这类局面的通用小技巧。
不要用 Markdown 标题，可以分 2 到 4 段。`;
}

// 助手的"请 AI 讲解"
export async function brainExplain(brain, view, advice, { signal, onText } = {}) {
  const prompt = explainPrompt(view, advice);
  if (brain === 'page-claude') {
    const sample = await getSample();
    if (!sample) throw { code: 'unavailable' };
    return (await sample(prompt, { signal, onText, modelTier: 'default' })).text;
  }
  const j = await serverPost('api/ask', { brainId: brain.slice(4), prompt }, signal);
  onText?.({ text: j.text });
  return j.text;
}

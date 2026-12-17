// 各家模型的调用适配。只在服务器端运行：API key 从环境变量读，从不发给浏览器。
// type:
//   openai           —— OpenAI Chat Completions 兼容接口：GPT、Gemini（OpenAI 兼容端点）、DeepSeek、通义、Kimi、OpenRouter、Ollama、vLLM……
//   openai-responses —— OpenAI Responses 接口：Codex 系列等只支持这个接口的模型
//   anthropic        —— Anthropic Messages 接口：Claude
//   http             —— 外部扑克 AI：把牌局 JSON POST 给它，它回一个动作

export class BrainError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function keyFor(brain, env = process.env) {
  return brain.apiKeyEnv ? env[brain.apiKeyEnv] || '' : '';
}

// 是否配置齐全（需要 key 的有没有 key）
export function isReady(brain, env = process.env) {
  if (brain.type === 'http') return !!brain.url;
  if (!brain.model) return false;
  return !brain.apiKeyEnv || !!keyFor(brain, env);
}

async function post(url, headers, body, { timeoutMs = 90000, fetchImpl = fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e) {
    throw new BrainError(e.name === 'AbortError' ? 'timeout' : 'network', e.name === 'AbortError' ? '模型超时' : '连不上：' + e.message);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) {
    const code = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate_limited' : res.status === 404 ? 'not_found' : 'upstream';
    throw new BrainError(code, `HTTP ${res.status}：${text.slice(0, 300)}`, res.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new BrainError('bad_response', '返回的不是 JSON：' + text.slice(0, 200));
  }
}

const trimSlash = (u) => String(u || '').replace(/\/+$/, '');

// 调模型拿一段文字
export async function complete(brain, prompt, opts = {}) {
  const env = opts.env || process.env;
  const key = keyFor(brain, env);
  if (brain.apiKeyEnv && !key) throw new BrainError('no_key', `没有设置环境变量 ${brain.apiKeyEnv}`);
  if (brain.type === 'openai') {
    const j = await post(trimSlash(brain.baseUrl) + '/chat/completions', key ? { authorization: 'Bearer ' + key } : {}, {
      model: brain.model,
      messages: [{ role: 'user', content: prompt }],
      ...(brain.extraBody || {}),
    }, opts);
    const t = j?.choices?.[0]?.message?.content;
    if (typeof t !== 'string' || !t.trim()) throw new BrainError('empty', '模型没有返回文字');
    return t;
  }
  if (brain.type === 'openai-responses') {
    const j = await post(trimSlash(brain.baseUrl || 'https://api.openai.com/v1') + '/responses', { authorization: 'Bearer ' + key }, {
      model: brain.model,
      input: prompt,
      ...(brain.extraBody || {}),
    }, opts);
    if (typeof j.output_text === 'string' && j.output_text.trim()) return j.output_text;
    const parts = [];
    for (const item of j.output || []) for (const c of item.content || []) if (c.type === 'output_text' && c.text) parts.push(c.text);
    if (!parts.length) throw new BrainError('empty', '模型没有返回文字');
    return parts.join('\n');
  }
  if (brain.type === 'anthropic') {
    const j = await post(trimSlash(brain.baseUrl || 'https://api.anthropic.com') + '/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, {
      model: brain.model,
      max_tokens: brain.maxTokens || 1024,
      messages: [{ role: 'user', content: prompt }],
      ...(brain.extraBody || {}),
    }, opts);
    const t = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    if (!t.trim()) throw new BrainError('empty', '模型没有返回文字');
    return t;
  }
  throw new BrainError('bad_config', '这个大脑不支持文字问答：' + brain.type);
}

// 从模型回答里取出一个 JSON 对象：整段、代码块、或第一个 { 到最后一个 }
export function extractJson(text) {
  const tries = [text];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) tries.push(fence[1]);
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) {
    try {
      const v = JSON.parse(t.trim());
      if (v && typeof v === 'object') return v;
    } catch { /* 试下一个 */ }
  }
  throw new BrainError('invalid_json', '回答里找不到 JSON：' + text.slice(0, 200));
}

function cleanDecision(v) {
  const action = String(v.action || v.type || '').toLowerCase();
  return {
    action,
    amount: Number(v.amount),
    say: typeof v.say === 'string' ? v.say.slice(0, 40) : '',
    why: typeof v.why === 'string' ? v.why.slice(0, 300) : '',
  };
}

// 大模型出一步牌最多等多久，和网页里的限时（js/ai/llm.js 的 THINK_LIMIT_MS）一致：网页到点已经改由规则代打，服务器也就不必再等
export const DECIDE_TIMEOUT_MS = 15000;

// 做一个决定。prompt 给大模型；view/legal 给外部扑克 AI。
export async function decide(brain, { prompt, view, legal }, opts = {}) {
  if (brain.type === 'http') {
    const j = await post(brain.url, brain.headers || {}, { protocol: 'holdem-practice/1', view, legal }, { timeoutMs: brain.timeoutMs || 30000, ...opts });
    return cleanDecision(j);
  }
  const text = await complete(brain, prompt, { timeoutMs: DECIDE_TIMEOUT_MS, ...opts });
  return cleanDecision(extractJson(text));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server/server.mjs';
import { extractJson, decide, DECIDE_TIMEOUT_MS } from '../server/providers.mjs';

// 一个假的"上游"：同时扮演 OpenAI 兼容、Responses、Anthropic 和外部扑克 AI
function mockUpstream() {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const j = body ? JSON.parse(body) : {};
    seen.push({ url: req.url, headers: req.headers, body: j });
    const ok = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/chat/completions') {
      if (req.headers.authorization !== 'Bearer k-openai') { res.writeHead(401); return res.end('{"error":"bad key"}'); }
      return ok({ choices: [{ message: { content: '我想一下……\n```json\n{"action":"raise","amount":60,"say":"来吧","why":"位置好"}\n```' } }] });
    }
    if (req.url === '/v1/responses') return ok({ output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"action":"call","why":"赔率够"}' }] }] });
    if (req.url === '/v1/messages') return ok({ content: [{ type: 'text', text: '{"action":"fold","say":"不跟了"}' }] });
    if (req.url === '/act') return ok({ action: 'check', why: '外部 AI' });
    res.writeHead(404);
    res.end();
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, base: `http://127.0.0.1:${srv.address().port}` })));
}

async function setup() {
  const up = await mockUpstream();
  const list = [
    { id: 'gpt', name: 'GPT', type: 'openai', baseUrl: up.base + '/v1', model: 'm-chat', apiKeyEnv: 'K_OPENAI' },
    { id: 'bad', name: 'Bad', type: 'openai', baseUrl: up.base + '/v1', model: 'm-chat', apiKeyEnv: 'K_WRONG' },
    { id: 'nokey', name: 'NoKey', type: 'openai', baseUrl: up.base + '/v1', model: 'm', apiKeyEnv: 'K_MISSING' },
    { id: 'codex', name: 'Codex', type: 'openai-responses', baseUrl: up.base + '/v1', model: 'm-resp', apiKeyEnv: 'K_OPENAI' },
    { id: 'claude', name: 'Claude', type: 'anthropic', baseUrl: up.base, model: 'm-claude', apiKeyEnv: 'K_ANT' },
    { id: 'bot', name: 'Bot', type: 'http', url: up.base + '/act' },
  ];
  const env = { K_OPENAI: 'k-openai', K_WRONG: 'nope', K_ANT: 'k-ant' };
  const app = createServer({ brains: { list, byId: Object.fromEntries(list.map((b) => [b.id, b])) }, env });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = async (path, body) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  return { up, app, base, post, close: () => { app.close(); up.srv.close(); } };
}

test('/api/brains 列出大脑，不泄漏密钥', async () => {
  const t = await setup();
  try {
    const r = await fetch(t.base + '/api/brains');
    const text = await r.text();
    assert.ok(!text.includes('k-openai') && !text.includes('k-ant'), '不能把 key 发给浏览器');
    const j = JSON.parse(text);
    const by = Object.fromEntries(j.brains.map((b) => [b.id, b]));
    assert.equal(by.gpt.ready, true);
    assert.equal(by.nokey.ready, false);
    assert.equal(by.nokey.needs, 'K_MISSING');
    assert.equal(by.bot.ready, true);
  } finally { t.close(); }
});

test('四种接口都能拿到动作', async () => {
  const t = await setup();
  try {
    let r = await t.post('/api/act', { brainId: 'gpt', prompt: 'P1' });
    assert.deepEqual(r.json, { action: 'raise', amount: 60, say: '来吧', why: '位置好' });
    const chat = t.up.seen.find((s) => s.url === '/v1/chat/completions');
    assert.equal(chat.body.model, 'm-chat');
    assert.equal(chat.body.messages[0].content, 'P1');

    r = await t.post('/api/act', { brainId: 'codex', prompt: 'P2' });
    assert.equal(r.json.action, 'call');
    assert.equal(t.up.seen.find((s) => s.url === '/v1/responses').body.input, 'P2');

    r = await t.post('/api/act', { brainId: 'claude', prompt: 'P3' });
    assert.equal(r.json.action, 'fold');
    const ant = t.up.seen.find((s) => s.url === '/v1/messages');
    assert.equal(ant.headers['x-api-key'], 'k-ant');
    assert.equal(ant.headers['anthropic-version'], '2023-06-01');
    assert.equal(ant.body.model, 'm-claude');
    assert.ok(ant.body.max_tokens > 0);

    r = await t.post('/api/act', { brainId: 'bot', prompt: 'ignored', view: { stage: 'flop' }, legal: { canCheck: true } });
    assert.equal(r.json.action, 'check');
    const hb = t.up.seen.find((s) => s.url === '/act');
    assert.equal(hb.body.protocol, 'holdem-practice/1');
    assert.deepEqual(hb.body.view, { stage: 'flop' });
  } finally { t.close(); }
});

test('错误：密钥错误、没设密钥、未知大脑', async () => {
  const t = await setup();
  try {
    let r = await t.post('/api/act', { brainId: 'bad', prompt: 'x' });
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'auth');
    r = await t.post('/api/act', { brainId: 'nokey', prompt: 'x' });
    assert.equal(r.json.error.code, 'no_key');
    r = await t.post('/api/act', { brainId: 'zzz', prompt: 'x' });
    assert.equal(r.status, 400);
  } finally { t.close(); }
});

test('静态文件只公开网页，不公开服务器配置', async () => {
  const t = await setup();
  try {
    const home = await fetch(t.base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<meta name="holdem-server" content="1">\n<\/head>/, '首页带上"有本地服务器"的标记');
    assert.equal((await fetch(t.base + '/js/engine/game.js')).status, 200);
    const mp3 = await fetch(t.base + '/sounds/chip-lay-1.mp3');
    assert.equal(mp3.status, 200, '音效文件要能访问');
    assert.equal(mp3.headers.get('content-type'), 'audio/mpeg');
    assert.equal((await fetch(t.base + '/server/brains.example.json')).status, 404);
    assert.equal((await fetch(t.base + '/package.json')).status, 404);
    assert.equal((await fetch(t.base + '/js/../server/server.mjs')).status, 404);
    assert.equal((await fetch(t.base + '/%2e%2e/%2e%2e/etc/passwd')).status, 404);
  } finally { t.close(); }
});

test('超时：大模型出一步牌等 15 秒，外部扑克 AI 按自己的设置（默认 30 秒）', async () => {
  assert.equal(DECIDE_TIMEOUT_MS, 15000);
  const waits = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => { waits.push(ms); return real(fn, ms, ...a); };
  const reply = (o) => async () => new Response(JSON.stringify(o), { status: 200 });
  try {
    const model = { id: 'm', type: 'openai', baseUrl: 'http://x/v1', model: 'm' };
    await decide(model, { prompt: 'p' }, { fetchImpl: reply({ choices: [{ message: { content: '{"action":"check"}' } }] }), env: {} });
    await decide({ id: 'b', type: 'http', url: 'http://x/act' }, {}, { fetchImpl: reply({ action: 'check' }) });
    await decide({ id: 'b2', type: 'http', url: 'http://x/act', timeoutMs: 60000 }, {}, { fetchImpl: reply({ action: 'check' }) });
  } finally {
    globalThis.setTimeout = real;
  }
  assert.deepEqual(waits, [15000, 30000, 60000]);
  // 真的到点会报 timeout
  const hang = (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  await assert.rejects(decide({ id: 'm', type: 'openai', baseUrl: 'http://x/v1', model: 'm' }, { prompt: 'p' }, { fetchImpl: hang, env: {}, timeoutMs: 30 }), (e) => e.code === 'timeout');
});

test('extractJson 容错', () => {
  assert.deepEqual(extractJson('{"action":"call"}'), { action: 'call' });
  assert.deepEqual(extractJson('好的。\n```json\n{"action":"fold"}\n```'), { action: 'fold' });
  assert.deepEqual(extractJson('我选择 {"action":"check"} 吧'), { action: 'check' });
  assert.throws(() => extractJson('跟注'));
});

// 用 http.request 才能自己设 Host 头
function raw(base, path, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method, headers }, async (res) => {
      let text = '';
      for await (const c of res) text += c;
      resolve({ status: res.statusCode, text });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('安全：只接受本机地址、同源、JSON 请求（防止别的网站借你的浏览器花你的 API 额度）', async () => {
  const t = await setup();
  const calls = () => t.up.seen.length;
  try {
    const before = calls();
    const body = JSON.stringify({ brainId: 'gpt', prompt: 'x' });
    // DNS 重绑定：Host 是别人的域名
    let r = await raw(t.base, '/api/brains', { headers: { host: 'evil.example:' + new URL(t.base).port } });
    assert.equal(r.status, 403);
    // 跨站"简单请求"：text/plain 不触发预检
    r = await raw(t.base, '/api/ask', { method: 'POST', headers: { 'content-type': 'text/plain' }, body });
    assert.equal(r.status, 415);
    // 跨站 JSON 请求：带别的 Origin
    r = await raw(t.base, '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body });
    assert.equal(r.status, 403);
    r = await raw(t.base, '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body });
    assert.equal(r.status, 403);
    assert.equal(calls(), before, '被拒绝的请求不能打到模型');
    // 同源、JSON：正常
    r = await raw(t.base, '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', origin: t.base }, body });
    assert.equal(r.status, 200);
    assert.equal(calls(), before + 1);
    // localhost 这个名字也可以
    r = await raw(t.base, '/api/brains', { headers: { host: 'localhost:' + new URL(t.base).port } });
    assert.equal(r.status, 200);
  } finally { t.close(); }
});

test('ALLOWED_HOSTS 可以加主机名', async () => {
  const { allowedHostsFrom } = await import('../server/server.mjs');
  const s = allowedHostsFrom({ HOST: '0.0.0.0', ALLOWED_HOSTS: 'poker.lan, 192.168.1.5' });
  assert.ok(s.has('poker.lan') && s.has('192.168.1.5') && s.has('127.0.0.1'));
  assert.ok(!s.has('0.0.0.0'));
});

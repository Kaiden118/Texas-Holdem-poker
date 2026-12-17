// 本地服务器：提供网页 + 代为调用各家模型 + 存战绩。只依赖 Node 自带的模块（战绩用 Node 22.13+ 自带的 SQLite，更早的版本存 JSON 文件）。
// 用法：node server/server.mjs            （默认 http://127.0.0.1:8080，只有这台电脑能打开）
//       PORT=9000 node server/server.mjs
//       node server/server.mjs --host     （npm run host：开联机房间，同一 Wi-Fi 的朋友也能连进来）
// 联机房间见 online.mjs。开放给别人的只有网页文件和 /api/online/*；模型、战绩、开房只有这台电脑自己能用。
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, complete, isReady, BrainError } from './providers.mjs';
import { openStats } from './stats-db.mjs';
import { cleanGame, cleanHand } from '../js/stats/record.js';
import { createLobby, OnlineError } from './online.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = normalize(join(HERE, '..'));
const OPEN = process.argv.includes('--host'); // 联机模式：网页和房间接口对局域网 / 隧道开放
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || (OPEN ? '0.0.0.0' : '127.0.0.1');

export function loadBrains(file) {
  const path = file || process.env.BRAINS_FILE || (existsSync(join(HERE, 'brains.json')) ? join(HERE, 'brains.json') : join(HERE, 'brains.example.json'));
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  const list = (cfg.brains || []).filter((b) => b && b.id && b.type);
  return { path, list, byId: Object.fromEntries(list.map((b) => [b.id, b])) };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8' };
const PUBLIC = ['index.html', 'css', 'js', 'sounds']; // 只公开这些，server/ 和配置文件不对外

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, limit = 512 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new BrainError('too_large', '请求太大');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

// 允许的主机名：本机，加上 HOST 和 ALLOWED_HOSTS（逗号分隔）里写的。
// 这台服务器拿着你的 API key：只认本机地址，挡住 DNS 重绑定；只认同源请求，挡住别的网站借你的浏览器调用它。
export function allowedHostsFrom(env = process.env) {
  const set = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (env.HOST && !['0.0.0.0', '::'].includes(env.HOST)) set.add(env.HOST.toLowerCase());
  for (const h of String(env.ALLOWED_HOSTS || '').split(',')) if (h.trim()) set.add(h.trim().toLowerCase());
  return set;
}
const hostnameOf = (h) => {
  try { return new URL('http://' + h).hostname.toLowerCase(); } catch { return null; }
};

// 经过代理（比如 Cloudflare 隧道）转进来的请求会带这些头：连接虽然来自本机，人却不在这台电脑前
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'true-client-ip'];
const loopback = (a = '') => /^(127\.|::1$|::ffff:127\.)/.test(a);

// 是不是这台电脑自己（或 ALLOWED_HOSTS 里你自己的设备）发来的：只有这样的请求能用模型、看战绩、开房间。
// 联机模式下再加一条：连接必须来自本机，局域网里的朋友就算用了 ALLOWED_HOSTS 里的地址也不行
export function trusted(req, allowed, open = false) {
  if (!allowed.has(hostnameOf(req.headers.host || ''))) return false;
  if (PROXY_HEADERS.some((h) => req.headers[h] != null)) return false;
  return !open || loopback(req.socket.remoteAddress);
}

// pub：联机模式下对外开放的地址（网页文件、房间接口），不检查主机名；跨站检查照做
function refuse(req, allowed, pub = false) {
  if (!pub && !allowed.has(hostnameOf(req.headers.host || ''))) return [403, 'bad_host', '只接受本机地址访问（可用 ALLOWED_HOSTS 添加）'];
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    let o;
    try { o = new URL(origin); } catch { return [403, 'bad_origin', '来源不对'] ; }
    if (o.host.toLowerCase() !== String(req.headers.host).toLowerCase()) return [403, 'bad_origin', '不接受其他网站发来的请求'];
  } else if (origin === 'null') return [403, 'bad_origin', '不接受其他网站发来的请求'];
  if (req.method === 'POST' && !/^application\/json\b/i.test(req.headers['content-type'] || '')) return [415, 'bad_type', '请求必须是 JSON'];
  return null;
}

// stats：战绩数据库（openStats 的返回值）；不给就没有 /api/stats
// lobby：联机房间（createLobby 的返回值）；open：联机模式，网页和房间接口对外开放
export function createServer({ brains = loadBrains(), env = process.env, fetchImpl, allowedHosts = allowedHostsFrom(env), stats = null, lobby = null, open = false } = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const room = url.pathname.startsWith('/api/online/');
    const pub = open && (room ? url.pathname !== '/api/online/create' : !url.pathname.startsWith('/api/'));
    const bad = refuse(req, allowedHosts, pub);
    if (bad) return send(res, bad[0], { error: { code: bad[1], message: bad[2] } });
    const mine = trusted(req, allowedHosts, open);
    if (!mine && !pub) return send(res, 403, { error: { code: 'not_local', message: '这个功能只有运行服务器的那台电脑能用' } });
    try {
      if (room) {
        if (!lobby) return send(res, 404, { error: { code: 'no_online', message: '这台服务器没有打开联机' } });
        if (req.method !== 'POST') return send(res, 405, { error: { code: 'method', message: '不支持' } });
        const body = await readBody(req, 8 * 1024);
        const op = url.pathname.slice('/api/online/'.length);
        if (op === 'poll') {
          let over = false;
          const cancel = lobby.poll(body, (data) => {
            if (over) return;
            over = true;
            send(res, 200, data);
          });
          res.on('close', () => {
            if (!over) { over = true; cancel(); }
          });
          return;
        }
        const fn = { create: lobby.create, join: lobby.join, start: lobby.start, act: lobby.act, rebuy: lobby.rebuy, back: lobby.back, leave: lobby.leave, close: lobby.close }[op];
        if (!fn) return send(res, 404, { error: { code: 'unknown', message: '没有这个操作' } });
        return send(res, 200, fn(body));
      }
      if (url.pathname === '/api/brains' && req.method === 'GET') {
        return send(res, 200, {
          brains: brains.list.map((b) => ({ id: b.id, name: b.name || b.id, type: b.type, model: b.model || null, ready: isReady(b, env), needs: b.apiKeyEnv && !isReady(b, env) ? b.apiKeyEnv : null })),
        });
      }
      if (url.pathname === '/api/act' && req.method === 'POST') {
        const body = await readBody(req);
        const brain = brains.byId[body.brainId];
        if (!brain) return send(res, 400, { error: { code: 'unknown_brain', message: '没有这个大脑：' + body.brainId } });
        const d = await decide(brain, { prompt: String(body.prompt || ''), view: body.view, legal: body.legal }, { env, fetchImpl });
        return send(res, 200, d);
      }
      if (url.pathname === '/api/ask' && req.method === 'POST') {
        const body = await readBody(req);
        const brain = brains.byId[body.brainId];
        if (!brain) return send(res, 400, { error: { code: 'unknown_brain', message: '没有这个大脑：' + body.brainId } });
        const text = await complete(brain, String(body.prompt || ''), { env, fetchImpl });
        return send(res, 200, { text });
      }
      if (url.pathname === '/api/stats' || url.pathname === '/api/stats/clear') {
        if (!stats) return send(res, 503, { error: { code: 'no_stats', message: '这台服务器没有打开战绩数据库' } });
        if (url.pathname === '/api/stats' && req.method === 'GET') {
          return send(res, 200, { store: { kind: stats.kind, file: stats.file }, ...stats.load() });
        }
        if (url.pathname === '/api/stats' && req.method === 'POST') {
          const body = await readBody(req, 1024 * 1024);
          const raw = { games: Array.isArray(body.games) ? body.games.slice(0, 500) : [], hands: Array.isArray(body.hands) ? body.hands.slice(0, 2000) : [] };
          const games = raw.games.map(cleanGame).filter(Boolean);
          const hands = raw.hands.map(cleanHand).filter(Boolean);
          stats.save({ games, hands });
          return send(res, 200, { ok: true, games: games.length, hands: hands.length, dropped: raw.games.length + raw.hands.length - games.length - hands.length });
        }
        if (url.pathname === '/api/stats/clear' && req.method === 'POST') {
          stats.clear();
          return send(res, 200, { ok: true });
        }
        return send(res, 405, { error: { code: 'method', message: '不支持' } });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { code: 'method', message: '不支持' } });
      // 静态文件
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = normalize(join(ROOT, rel));
      const top = rel.split('/')[0];
      if (!file.startsWith(ROOT + sep) || !PUBLIC.includes(top)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      if (rel === 'index.html') {
        // 告诉网页"有本地服务器"：网页只在看到这个标记时才去请求 /api，放在 GitHub Pages 等静态托管上就不会发出注定 404 的请求。
        // 连进来的朋友只拿到联机的标记（guest），不会去请求模型和战绩接口
        const marks = (mine ? '<meta name="holdem-server" content="1">\n' : '') + (lobby ? `<meta name="holdem-online" content="${mine ? (open ? 'host-open' : 'host') : 'guest'}">\n` : '');
        const html = (await readFile(file, 'utf8')).replace('</head>', marks + '</head>');
        return send(res, 200, html, TYPES['.html']);
      }
      return send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
    } catch (e) {
      if (e instanceof OnlineError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof SyntaxError) return send(res, 400, { error: { code: 'bad_json', message: '请求不是有效的 JSON' } });
      const code = e instanceof BrainError ? e.code : 'server';
      const status = code === 'too_large' ? 413 : 502;
      if (!(e instanceof BrainError)) console.error(e);
      return send(res, status, { error: { code, message: String(e.message || e).slice(0, 500) } });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const brains = loadBrains();
  const stats = await openStats({ file: process.env.STATS_DB || join(ROOT, 'data', 'stats.db') });
  const lanUrls = () => Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && (a.family === 'IPv4' || a.family === 4)).map((a) => `http://${a.address}:${PORT}/`);
  const lobby = createLobby({ invite: (code) => ({ open: OPEN, port: PORT, urls: OPEN ? lanUrls().map((u) => u + '?room=' + code) : [] }) });
  createServer({ brains, stats, lobby, open: OPEN }).listen(PORT, HOST, () => {
    console.log(`德州扑克练习场：http://${OPEN ? 'localhost' : HOST}:${PORT}`);
    if (OPEN) {
      console.log('联机模式：在这台电脑上打开上面的地址开房间。同一 Wi-Fi 的朋友用这些地址：');
      for (const u of lanUrls()) console.log('  ' + u);
      console.log(`不在同一网络的朋友：另开一个终端运行  cloudflared tunnel --url http://localhost:${PORT}  ，把它给出的 https://….trycloudflare.com 地址发给朋友。`);
    }
    console.log(`战绩数据库：${stats.file}（${stats.kind === 'sqlite' ? 'SQLite' : 'JSON 文件，Node 22.13 以上会改用 SQLite'}）`);
    console.log(`模型配置：${brains.path}`);
    for (const b of brains.list) console.log(`  ${isReady(b) ? '✓' : '·'} ${b.name || b.id}（${b.type}${b.model ? ' / ' + b.model : ''}）${isReady(b) ? '' : b.apiKeyEnv ? ' 需要环境变量 ' + b.apiKeyEnv : ' 配置不完整'}`);
  });
}

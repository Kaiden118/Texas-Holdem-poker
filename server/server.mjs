// 本地服务器：提供网页 + 代为调用各家模型 + 存战绩。只依赖 Node 自带的模块（战绩用 Node 22.13+ 自带的 SQLite，更早的版本存 JSON 文件）。
// 用法：node server/server.mjs            （默认 http://127.0.0.1:8080）
//       PORT=9000 node server/server.mjs
// 以后做联网对战，也从这里加房间和 WebSocket。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, complete, isReady, BrainError } from './providers.mjs';
import { openStats } from './stats-db.mjs';
import { cleanGame, cleanHand } from '../js/stats/record.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = normalize(join(HERE, '..'));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';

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

function refuse(req, allowed) {
  if (!allowed.has(hostnameOf(req.headers.host || ''))) return [403, 'bad_host', '只接受本机地址访问（可用 ALLOWED_HOSTS 添加）'];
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
export function createServer({ brains = loadBrains(), env = process.env, fetchImpl, allowedHosts = allowedHostsFrom(env), stats = null } = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const bad = refuse(req, allowedHosts);
    if (bad) return send(res, bad[0], { error: { code: bad[1], message: bad[2] } });
    try {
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
        // 告诉网页"有本地服务器"：网页只在看到这个标记时才去请求 /api，放在 GitHub Pages 等静态托管上就不会发出注定 404 的请求
        const html = (await readFile(file, 'utf8')).replace('</head>', '<meta name="holdem-server" content="1">\n</head>');
        return send(res, 200, html, TYPES['.html']);
      }
      return send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
    } catch (e) {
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
  createServer({ brains, stats }).listen(PORT, HOST, () => {
    console.log(`德州扑克练习场：http://${HOST}:${PORT}`);
    console.log(`战绩数据库：${stats.file}（${stats.kind === 'sqlite' ? 'SQLite' : 'JSON 文件，Node 22.13 以上会改用 SQLite'}）`);
    console.log(`模型配置：${brains.path}`);
    for (const b of brains.list) console.log(`  ${isReady(b) ? '✓' : '·'} ${b.name || b.id}（${b.type}${b.model ? ' / ' + b.model : ''}）${isReady(b) ? '' : b.apiKeyEnv ? ' 需要环境变量 ' + b.apiKeyEnv : ' 配置不完整'}`);
  });
}

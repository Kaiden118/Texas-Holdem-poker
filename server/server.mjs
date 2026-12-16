// 本地服务器：提供网页 + 代为调用各家模型。只依赖 Node 18+ 自带的模块。
// 用法：node server/server.mjs            （默认 http://127.0.0.1:8080）
//       PORT=9000 node server/server.mjs
// 以后做联网对战，也从这里加房间和 WebSocket。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, complete, isReady, BrainError } from './providers.mjs';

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

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8' };
const PUBLIC = ['index.html', 'css', 'js']; // 只公开这些，server/ 和配置文件不对外

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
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

export function createServer({ brains = loadBrains(), env = process.env, fetchImpl } = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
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
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { code: 'method', message: '不支持' } });
      // 静态文件
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = normalize(join(ROOT, rel));
      const top = rel.split('/')[0];
      if (!file.startsWith(ROOT + sep) || !PUBLIC.includes(top)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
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
  createServer({ brains }).listen(PORT, HOST, () => {
    console.log(`德州扑克练习场：http://${HOST}:${PORT}`);
    console.log(`模型配置：${brains.path}`);
    for (const b of brains.list) console.log(`  ${isReady(b) ? '✓' : '·'} ${b.name || b.id}（${b.type}${b.model ? ' / ' + b.model : ''}）${isReady(b) ? '' : b.apiKeyEnv ? ' 需要环境变量 ' + b.apiKeyEnv : ' 配置不完整'}`);
  });
}

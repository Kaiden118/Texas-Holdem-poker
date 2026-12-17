import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../server/server.mjs';
import { openStats } from '../server/stats-db.mjs';

const brains = { list: [], byId: {} };
// Node 22.13 以下没有自带 SQLite，服务器退回 JSON 文件（CI 在 18、20、22 上都跑）
const KIND = (await openStats({ file: ':memory:' })).kind;
const H = (no, o = {}) => ({ id: 'g1:' + no, game: 'g1', no, t: 1000 + no, bb: 20, n: 3, pos: 'BTN', net: 20, vpip: true, pfr: true, flop: false, sd: false, sdWon: false, vs: [], dn: 1, ds: 90, bad: 0, ...o });
const G = { id: 'g1', t0: 1000, t1: 1000, mode: 'play', bb: 20, chips: 2000, result: null, revealed: false, opps: [{ name: '阿凯', style: 'lag', secret: false, brain: 'rule' }] };

async function up(stats) {
  const app = createServer({ brains, stats, env: {} });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const call = async (path, body, headers = {}) => {
    const r = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { call, base, close: () => app.close() };
}

test('/api/stats：存、读、去掉坏记录、清空', async () => {
  const t = await up(await openStats({ file: ':memory:' }));
  try {
    let r = await t.call('/api/stats');
    assert.equal(r.status, 200);
    assert.equal(r.json.store.kind, KIND);
    assert.deepEqual([r.json.games.length, r.json.hands.length], [0, 0]);
    r = await t.call('/api/stats', { games: [G], hands: [H(1), H(2, { net: -20 }), { id: 'bad id', no: 1 }, H(3, { evil: '<script>' })] });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.games, r.json.hands, r.json.dropped], [1, 3, 1]);
    // 重复上传同一手只留一条；一局结束时再存一次，结果补上
    r = await t.call('/api/stats', { games: [{ ...G, result: 'win', t1: 2000, revealed: true }], hands: [H(1)] });
    r = await t.call('/api/stats');
    assert.equal(r.json.hands.length, 3);
    assert.equal(r.json.hands[2].evil, undefined, '不认识的字段不进数据库');
    assert.equal(r.json.games[0].result, 'win');
    r = await t.call('/api/stats/clear', {});
    assert.equal(r.status, 200);
    r = await t.call('/api/stats');
    assert.equal(r.json.hands.length, 0);
  } finally { t.close(); }
});

test('/api/stats：别的网站读不到、写不进', async () => {
  const t = await up(await openStats({ file: ':memory:' }));
  try {
    let r = await t.call('/api/stats', { hands: [H(1)] }, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    r = await t.call('/api/stats/clear', {}, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    r = await t.call('/api/stats', undefined, { origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    r = await t.call('/api/stats');
    assert.equal(r.json.hands.length, 0);
  } finally { t.close(); }
});

test('没有打开数据库时 /api/stats 返回 503', async () => {
  const t = await up(null);
  try {
    const r = await t.call('/api/stats');
    assert.equal(r.status, 503);
    assert.equal(r.json.error.code, 'no_stats');
  } finally { t.close(); }
});

test('数据库文件：关掉再打开数据还在（SQLite 和 JSON 退路）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'holdem-stats-'));
  try {
    for (const forceJson of [false, true]) {
      const file = join(dir, 'stats.db');
      let s = await openStats({ file, forceJson });
      s.save({ games: [G], hands: [H(1), H(2)] });
      s.close();
      assert.ok(existsSync(forceJson || KIND === 'json' ? join(dir, 'stats.json') : file));
      s = await openStats({ file, forceJson });
      const d = s.load();
      assert.equal(d.hands.length, 2, s.kind);
      assert.equal(d.games[0].opps[0].name, '阿凯');
      s.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { browserStore, claudeStore, makeStatsStore } from '../js/stats/store.js';

const H = (game, no, o = {}) => ({ id: game + ':' + no, game, no, t: no, bb: 20, n: 2, pos: 'BTN', net: 10, vpip: true, pfr: false, flop: false, sd: false, sdWon: false, vs: [], dn: 0, ds: 0, bad: 0, ...o });
const G = (id, o = {}) => ({ id, t0: 1, t1: 1, mode: 'play', bb: 20, chips: 2000, result: null, revealed: false, opps: [], ...o });

// 一个按 claude.ai 数据库接口行为写的假库：文档整体替换、按字段排序分页、文档大小上限
function fakeDb() {
  const docs = new Map();
  let writes = 0;
  const snapOf = (path) => ({ exists: docs.has(path), data: () => (docs.has(path) ? JSON.parse(docs.get(path)) : undefined), metadata: { fromCache: false }, id: path.split('/').pop() });
  const query = (prefix, st = {}) => ({
    orderBy: (f) => query(prefix, { ...st, f }),
    limit: (n) => query(prefix, { ...st, n }),
    where: (f, op, v) => query(prefix, { ...st, gt: v }),
    async get() {
      let list = [...docs.keys()].filter((k) => k.startsWith(prefix + '/') && k.split('/').length === prefix.split('/').length + 1).map(snapOf);
      list.sort((a, b) => (a.data().k < b.data().k ? -1 : 1));
      if (st.gt) list = list.filter((d) => d.data().k > st.gt);
      return { docs: list.slice(0, st.n || 1000) };
    },
  });
  return {
    docs, get writes() { return writes; },
    collection(path) {
      return {
        ...query(path),
        doc: (id) => ({
          get: async () => snapOf(path + '/' + id),
          set: async (body) => {
            const s = JSON.stringify(body);
            if (s.length > 256 * 1024) throw { code: 'invalid_argument', message: 'too big' };
            writes++;
            docs.set(path + '/' + id, s);
          },
          delete: async () => docs.delete(path + '/' + id),
        }),
      };
    },
  };
}

test('claude.ai 数据库：每局一个文档，长局分块，结果不会被旧数据覆盖', async () => {
  const db = fakeDb();
  const s = claudeStore(db, 'u1');
  await s.save({ games: [G('a')], hands: [H('a', 1), H('a', 2)] });
  await s.save({ games: [G('a', { t1: 5 })], hands: [H('a', 3)] });
  await s.save({ games: [G('a', { result: 'lose', revealed: true })] });
  const hands = Array.from({ length: 450 }, (_, i) => H('b', i + 1));
  await s.save({ games: [G('b')], hands });
  assert.deepEqual([...db.docs.keys()].sort(), ['data/users/u1/g~a~0', 'data/users/u1/g~b~0', 'data/users/u1/g~b~1', 'data/users/u1/g~b~2']);
  // 换一个页面（缓存清空）再读
  const s2 = claudeStore(db, 'u1');
  const d = await s2.load();
  assert.equal(d.hands.length, 453);
  assert.equal(d.games.find((g) => g.id === 'a').result, 'lose');
  // 新页面先读再写：不会把之前存的手牌冲掉
  await s2.save({ hands: [H('a', 4)] });
  assert.equal((await claudeStore(db, 'u1').load()).hands.filter((h) => h.game === 'a').length, 4);
  await s2.clear();
  assert.equal(db.docs.size, 0);
});

test('后端写失败：先存浏览器，下次读的时候补传并从浏览器删掉', async () => {
  const saved = { games: [], hands: [] };
  let down = true;
  const backend = {
    kind: 'sqlite', where: { file: 'x' },
    async save(x) { if (down) throw { code: 'network' }; saved.games.push(...x.games); saved.hands.push(...x.hands); },
    async load() { if (down) throw { code: 'network', message: '连不上' }; return { games: saved.games.slice(), hands: saved.hands.slice() }; },
    async clear() { saved.games = []; saved.hands = []; },
  };
  const local = browserStore(undefined); // 没有 IndexedDB：内存
  const st = makeStatsStore({ local, pickBackend: async () => backend });
  await st.record(G('g'), H('g', 1));
  await st.record(null, H('g', 2));
  let d = await st.load();
  assert.equal(d.offline, true);
  assert.equal(d.hands.length, 2, '连不上时显示浏览器里的');
  down = false;
  d = await st.load();
  assert.equal(d.offline, undefined);
  assert.equal(saved.hands.length, 2, '补传了');
  assert.equal((await local.load()).hands.length, 0, '补传后从浏览器删掉');
  assert.equal(d.hands.length, 2, '不重复');
  assert.deepEqual(d.where, { kind: 'sqlite', store: { file: 'x' } }, '告诉页面数据存在哪');
  await st.record(null, H('g', 3));
  assert.equal(saved.hands.length, 3);
  await st.clear();
  assert.equal((await st.load()).hands.length, 0);
});

test('没有后端：只存浏览器', async () => {
  const st = makeStatsStore({ local: browserStore(undefined), pickBackend: async () => null });
  await st.record(G('g'), H('g', 1));
  await st.record(G('g', { result: 'win' }));
  const d = await st.load();
  assert.equal(d.where.kind, 'browser');
  assert.equal(d.games[0].result, 'win');
  assert.equal(d.hands.length, 1);
});

test('坏记录不进存储', async () => {
  const st = makeStatsStore({ local: browserStore(undefined), pickBackend: async () => null });
  await st.record({ id: 'x y' }, { id: 1 });
  const d = await st.load();
  assert.deepEqual([d.games.length, d.hands.length], [0, 0]);
});

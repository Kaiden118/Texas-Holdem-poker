// 战绩存哪里，按能用的先后：
//   1. 本地服务器（npm start）：存进你电脑上的 SQLite 数据库 data/stats.db
//   2. claude.ai 上的网页版：存进它自带的数据库，只有你自己能读，换设备也在
//   3. 都没有（比如 GitHub Pages）：存在这个浏览器的 IndexedDB 里
// 1、2 写失败（服务器关了、断网）的记录先放进浏览器，下次连上时补传。
import { cleanGame, cleanHand, mergeGame } from './record.js';

const CHUNK = 200; // claude.ai 数据库一个文档最大 256 KB：一局每 200 手放一个文档（约 70 KB）
const TIMEOUT = 10000;

const withTimeout = (p, ms = TIMEOUT) =>
  Promise.race([p, new Promise((_, no) => setTimeout(() => no({ code: 'timeout', message: '数据库没有响应' }), ms))]);

// ---------- 浏览器：IndexedDB（用不了就只放内存） ----------
export function browserStore(idb = globalThis.indexedDB) {
  const mem = { games: new Map(), hands: new Map() };
  let dbp = null;
  const open = () =>
    (dbp ||= new Promise((ok) => {
      try {
        const req = idb.open('holdem-stats', 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('games', { keyPath: 'id' });
          req.result.createObjectStore('hands', { keyPath: 'id' });
        };
        req.onsuccess = () => ok(req.result);
        req.onerror = () => ok(null);
        req.onblocked = () => ok(null);
      } catch {
        ok(null); // 无痕模式、沙箱页面等：退回内存
      }
    }));
  const tx = async (mode, fn) => {
    const db = await open();
    if (!db) return fn(null);
    return new Promise((ok, no) => {
      const t = db.transaction(['games', 'hands'], mode);
      fn(t);
      t.oncomplete = () => ok();
      t.onerror = () => no(t.error);
      t.onabort = () => no(t.error);
    });
  };
  return {
    persistent: async () => !!(await open()),
    async save({ games = [], hands = [] }) {
      return tx('readwrite', (t) => {
        if (!t) {
          for (const g of games) mem.games.set(g.id, mergeGame(mem.games.get(g.id), g));
          for (const h of hands) mem.hands.set(h.id, h);
          return;
        }
        const gs = t.objectStore('games');
        for (const g of games) {
          const r = gs.get(g.id);
          r.onsuccess = () => gs.put(mergeGame(r.result ? cleanGame(r.result) : null, g));
        }
        const hs = t.objectStore('hands');
        for (const h of hands) hs.put(h);
      });
    },
    async load() {
      const db = await open();
      if (!db) return { games: [...mem.games.values()], hands: [...mem.hands.values()] };
      const t = db.transaction(['games', 'hands'], 'readonly');
      const get = (name) => new Promise((ok, no) => { const r = t.objectStore(name).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      const [games, hands] = await Promise.all([get('games'), get('hands')]);
      return { games: games.map(cleanGame).filter(Boolean), hands: hands.map(cleanHand).filter(Boolean) };
    },
    async remove({ games = [], hands = [] }) {
      return tx('readwrite', (t) => {
        if (!t) {
          for (const id of games) mem.games.delete(id);
          for (const id of hands) mem.hands.delete(id);
          return;
        }
        for (const id of games) t.objectStore('games').delete(id);
        for (const id of hands) t.objectStore('hands').delete(id);
      });
    },
    async clear() {
      return tx('readwrite', (t) => {
        mem.games.clear();
        mem.hands.clear();
        if (t) { t.objectStore('games').clear(); t.objectStore('hands').clear(); }
      });
    },
  };
}

// ---------- 本地服务器：/api/stats ----------
export function serverStore(fetchImpl = (...a) => fetch(...a)) {
  const call = async (path, body) => {
    let r;
    try {
      r = await withTimeout(fetchImpl(path, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    } catch (e) {
      throw e && e.code === 'timeout' ? e : { code: 'network', message: '本地服务器没有响应，可能已经关了' };
    }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.error) throw { code: j?.error?.code || 'http', message: j?.error?.message || 'HTTP ' + r.status };
    return j;
  };
  let file = null;
  return {
    kind: 'sqlite',
    get where() { return file; },
    async load() {
      const j = await call('api/stats');
      file = j.store;
      return { games: j.games.map(cleanGame).filter(Boolean), hands: j.hands.map(cleanHand).filter(Boolean) };
    },
    async save({ games = [], hands = [] }) {
      for (let i = 0; i < Math.max(1, hands.length); i += 1000) await call('api/stats', { games: i ? [] : games, hands: hands.slice(i, i + 1000) });
    },
    async clear() {
      await call('api/stats/clear', {});
    },
  };
}

// ---------- claude.ai：页面自带的数据库，存在你自己的私有目录 data/users/<你的 id>/ 下 ----------
// 每局一个文档（很长的局每 200 手一个）：{ k: 文档 id, game: 这局的信息, hands: [这些手的记录] }
export function claudeStore(db, uid) {
  const col = db.collection('data/users/' + uid);
  const docId = (gameId, chunk) => 'g~' + gameId + '~' + chunk;
  const cache = new Map(); // 文档 id → 读过的内容（这次打开页面之后）
  const chains = new Map(); // 同一个文档一次只写一个
  const serial = (id, fn) => {
    const p = (chains.get(id) || Promise.resolve()).catch(() => {}).then(fn);
    chains.set(id, p);
    return p;
  };
  async function read(id) {
    if (cache.has(id)) return cache.get(id);
    const snap = await withTimeout(col.doc(id).get());
    // 没读到、又只是缓存：不能当成“没有”，不然会把别的设备存的覆盖掉
    if (!snap.exists && snap.metadata && snap.metadata.fromCache) throw { code: 'unavailable', message: '数据库暂时连不上' };
    const d = snap.exists ? snap.data() : null;
    const body = { k: id, game: d ? cleanGame(d.game) : null, hands: d && Array.isArray(d.hands) ? d.hands.map(cleanHand).filter(Boolean) : [] };
    cache.set(id, body);
    return body;
  }
  const write = (id, game, hands) =>
    serial(id, async () => {
      const cur = await read(id);
      const byId = new Map(cur.hands.map((h) => [h.id, h]));
      for (const h of hands) byId.set(h.id, h);
      const next = { k: id, game: mergeGame(cur.game, game), hands: [...byId.values()].sort((a, b) => a.no - b.no) };
      await withTimeout(col.doc(id).set(next));
      cache.set(id, next);
    });
  return {
    kind: 'claude',
    where: null,
    async load() {
      const games = new Map();
      const hands = [];
      let last = null;
      for (let page = 0; page < 50; page++) {
        let q = col.orderBy('k').limit(500);
        if (last) q = q.where('k', '>', last);
        const snap = await withTimeout(q.get());
        for (const d of snap.docs) {
          const x = d.data();
          if (!x || typeof x.k !== 'string' || !x.k.startsWith('g~')) continue;
          const g = cleanGame(x.game);
          if (g) games.set(g.id, mergeGame(games.get(g.id), g));
          if (Array.isArray(x.hands)) for (const h of x.hands) { const c = cleanHand(h); if (c) hands.push(c); }
        }
        if (snap.docs.length < 500) break;
        last = snap.docs[snap.docs.length - 1].data().k;
      }
      return { games: [...games.values()], hands };
    },
    async save({ games = [], hands = [] }) {
      const metas = new Map(games.map((g) => [g.id, g]));
      const groups = new Map();
      for (const h of hands) {
        const id = docId(h.game, Math.floor((h.no - 1) / CHUNK));
        if (!groups.has(id)) groups.set(id, { gameId: h.game, hands: [] });
        groups.get(id).hands.push(h);
      }
      for (const g of games) {
        const id = docId(g.id, 0);
        if (![...groups.values()].some((x) => x.gameId === g.id)) groups.set(id, { gameId: g.id, hands: [] });
      }
      for (const [id, x] of groups) await write(id, metas.get(x.gameId) || null, x.hands);
    },
    async clear() {
      for (let page = 0; page < 50; page++) {
        const snap = await withTimeout(col.orderBy('k').limit(500).get());
        const mine = snap.docs.filter((d) => String(d.data()?.k || '').startsWith('g~'));
        for (const d of mine) await serial(d.id, () => withTimeout(col.doc(d.id).delete()));
        if (snap.docs.length < 500 || !mine.length) break;
      }
      cache.clear();
    },
  };
}

async function claudeBackend() {
  try {
    const [db, user] = await withTimeout(Promise.all([window.claude.use('db'), window.claude.use('user')]), 15000);
    if (!db || !user) return null;
    const uid = await user.id();
    return uid ? claudeStore(db, uid) : null; // 没登录：没有自己的私有目录，只存在浏览器里
  } catch {
    return null;
  }
}

// ---------- 合起来 ----------
export function makeStatsStore({ local = browserStore(), pickBackend } = {}) {
  let backendP = null;
  const backend = () =>
    (backendP ||= (pickBackend ||
      (async () => {
        if (window.claude) return claudeBackend();
        if (document.querySelector('meta[name="holdem-server"]')) return serverStore();
        return null;
      }))());
  let queue = Promise.resolve();
  const enqueue = (fn) => (queue = queue.catch(() => {}).then(fn));

  return {
    // 打完一手（或一局开始、结束）时调用：game 是这局的信息，hand 可以不给
    record(game, hand) {
      const games = game ? [cleanGame(game)].filter(Boolean) : [];
      const hands = hand ? [cleanHand(hand)].filter(Boolean) : [];
      if ((game && !games.length) || (hand && !hands.length)) console.warn('战绩记录没通过校验，没有保存：', { game, hand });
      if (!games.length && !hands.length) return Promise.resolve();
      return enqueue(async () => {
        const b = await backend();
        if (b) {
          try {
            await b.save({ games, hands });
            return;
          } catch { /* 先存在浏览器里，下次补传 */ }
        }
        await local.save({ games, hands }).catch(() => {});
      });
    },
    // 读全部记录；有后端时顺便把浏览器里没传上去的补传
    load() {
      return enqueue(async () => {
        const b = await backend();
        const mine = await local.load().catch(() => ({ games: [], hands: [] }));
        if (!b) return { ...mine, where: { kind: 'browser', persistent: await local.persistent() } };
        let remote;
        try {
          remote = await b.load();
        } catch (e) {
          return { ...mine, where: { kind: b.kind, store: b.where }, warn: (e && e.message) || '连不上数据库', offline: true };
        }
        let warn = null;
        if (mine.games.length || mine.hands.length) {
          try {
            await b.save(mine);
            await local.remove({ games: mine.games.map((g) => g.id), hands: mine.hands.map((h) => h.id) });
          } catch (e) {
            warn = (e && e.code === 'quota_exceeded' ? '数据库满了：' : '有记录还没传上去：') + ((e && e.message) || '');
          }
        }
        // 合并：同一局取两边信息合起来，同一手以数据库里的为准
        const games = new Map(remote.games.map((g) => [g.id, g]));
        for (const g of mine.games) games.set(g.id, mergeGame(games.get(g.id), g));
        const hands = new Map(mine.hands.map((h) => [h.id, h]));
        for (const h of remote.hands) hands.set(h.id, h);
        return { games: [...games.values()], hands: [...hands.values()], where: { kind: b.kind, store: b.where }, warn };
      });
    },
    clear() {
      return enqueue(async () => {
        const b = await backend();
        if (b) await b.clear();
        await local.clear();
      });
    },
  };
}

// 战绩数据库。Node 22.13 起自带 SQLite（node:sqlite），就存在 data/stats.db；
// 更早的 Node 没有它，退回存一个 JSON 文件 data/stats.json。两种都只在你自己电脑上。
// 换位置：STATS_DB=/某处/stats.db npm start
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { cleanGame, cleanHand, mergeGame } from '../js/stats/record.js';

async function loadSqlite() {
  // node:sqlite 每次加载都会打印“实验性功能”的警告；这里只把这一条静音
  const orig = process.emitWarning;
  process.emitWarning = function (w, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    if (type === 'ExperimentalWarning' && /sqlite/i.test(String(w?.message ?? w))) return;
    return orig.call(this, w, ...rest);
  };
  try {
    return (await import('node:sqlite')).DatabaseSync;
  } catch {
    return null;
  } finally {
    process.emitWarning = orig;
  }
}

const parse = (s, clean) => {
  try { return clean(JSON.parse(s)); } catch { return null; }
};

function sqliteStore(DatabaseSync, file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      result TEXT, mode TEXT, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hands (
      id TEXT PRIMARY KEY, game_id TEXT NOT NULL, hand_no INTEGER NOT NULL, played_at INTEGER NOT NULL,
      bb INTEGER NOT NULL, net INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS hands_game ON hands(game_id);
  `);
  const getGame = db.prepare('SELECT data FROM games WHERE id = ?');
  const putGame = db.prepare(`INSERT INTO games (id, started_at, updated_at, result, mode, data) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at, updated_at = excluded.updated_at, result = excluded.result, mode = excluded.mode, data = excluded.data`);
  const putHand = db.prepare(`INSERT INTO hands (id, game_id, hand_no, played_at, bb, net, data) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET game_id = excluded.game_id, hand_no = excluded.hand_no, played_at = excluded.played_at, bb = excluded.bb, net = excluded.net, data = excluded.data`);
  return {
    kind: 'sqlite',
    file,
    load() {
      return {
        games: db.prepare('SELECT data FROM games ORDER BY started_at').all().map((r) => parse(r.data, cleanGame)).filter(Boolean),
        hands: db.prepare('SELECT data FROM hands ORDER BY played_at, hand_no').all().map((r) => parse(r.data, cleanHand)).filter(Boolean),
      };
    },
    save({ games = [], hands = [] }) {
      db.exec('BEGIN');
      try {
        for (const g of games) {
          const old = getGame.get(g.id);
          const m = mergeGame(old ? parse(old.data, cleanGame) : null, g);
          putGame.run(m.id, m.t0, m.t1, m.result, m.mode, JSON.stringify(m));
        }
        for (const h of hands) putHand.run(h.id, h.game, h.no, h.t, h.bb, h.net, JSON.stringify(h));
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    clear() {
      db.exec('DELETE FROM hands; DELETE FROM games;');
    },
    close() {
      db.close();
    },
  };
}

function jsonStore(file) {
  let data = { v: 1, games: {}, hands: {} };
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      try { data = { ...data, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* 坏文件：从空的开始，原文件在第一次写入前改名留底 */ if (existsSync(file)) renameSync(file, file + '.bad-' + Date.now()); }
    }
  }
  const flush = () => {
    if (file === ':memory:') return;
    writeFileSync(file + '.tmp', JSON.stringify(data));
    renameSync(file + '.tmp', file); // 先写临时文件再改名，写到一半断电也不会把旧数据弄坏
  };
  return {
    kind: 'json',
    file,
    load() {
      return {
        games: Object.values(data.games).map(cleanGame).filter(Boolean).sort((a, b) => a.t0 - b.t0),
        hands: Object.values(data.hands).map(cleanHand).filter(Boolean).sort((a, b) => a.t - b.t),
      };
    },
    save({ games = [], hands = [] }) {
      for (const g of games) data.games[g.id] = mergeGame(cleanGame(data.games[g.id]), g);
      for (const h of hands) data.hands[h.id] = h;
      flush();
    },
    clear() {
      data = { v: 1, games: {}, hands: {} };
      flush();
    },
    close() {},
  };
}

// file：数据库文件路径；':memory:' 只放内存（测试用）。forceJson：测试 JSON 退路用
export async function openStats({ file, forceJson = false } = {}) {
  const DatabaseSync = forceJson ? null : await loadSqlite();
  if (DatabaseSync) return sqliteStore(DatabaseSync, file || 'data/stats.db');
  return jsonStore(file ? file.replace(/\.db$/, '.json') : 'data/stats.json');
}

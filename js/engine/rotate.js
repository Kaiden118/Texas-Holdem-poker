// 联机时把牌局视图转个方向，让看的人坐 0 号位：单机界面处处默认"你是 0 号位"，转过来就能原样使用。
// 座位号整体减 k（取模），顺时针顺序不变，所以庄位、盲注、行动顺序、位置名都不受影响。
// 只转 viewFor 给出的视图（深拷贝），不要拿去转服务器上的真实牌局。
export function rotateView(v, k) {
  const N = v.players.length;
  k = ((k % N) + N) % N;
  if (!k) return v;
  const r = (s) => (typeof s === 'number' && s >= 0 ? (s - k + N) % N : s);
  v.players = v.players.map((_, j) => v.players[(j + k) % N]);
  v.players.forEach((p, j) => (p.seat = j));
  for (const f of ['button', 'sbSeat', 'bbSeat', 'toAct', 'lastAggressor', 'viewer']) if (f in v) v[f] = r(v[f]);
  for (const e of v.log || []) if ('seat' in e) e.seat = r(e.seat);
  if (v.results) {
    for (const pot of v.results.pots || []) {
      if (pot.winners) pot.winners = pot.winners.map(r);
      if (pot.eligible) pot.eligible = pot.eligible.map(r);
    }
    if (v.results.won) v.results.won = Object.fromEntries(Object.entries(v.results.won).map(([s, a]) => [r(+s), a]));
  }
  return v;
}

// 反过来：转过的座位号换回服务器上的真实座位号
export const unrotate = (s, k, N) => (s + k) % N;

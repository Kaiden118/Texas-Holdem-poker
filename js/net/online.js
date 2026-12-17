// 联机：网页和房主的服务器（server/online.mjs）通信。全部是 POST + JSON；牌局状态用长轮询拿。
// 页面里的标记由服务器写入：host = 这台电脑自己（能开房间），host-open = 而且朋友能连进来（npm run host），guest = 连进来的朋友。
export function onlineMode() {
  if (typeof document === 'undefined' || window.claude) return null;
  return document.querySelector('meta[name="holdem-online"]')?.content || null;
}

export class NetError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function call(op, body, signal) {
  let r;
  try {
    r = await fetch('api/online/' + op, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new NetError('network', '连不上房主的电脑');
  }
  let j = null;
  try { j = await r.json(); } catch { /* 不是 JSON */ }
  if (!r.ok) throw new NetError(j?.error?.code || 'http_' + r.status, j?.error?.message || `出错了（${r.status}）`, r.status);
  return j;
}

// 每个房间的口令存在本机，刷新页面或断线后用它回到原来的座位
const KEY = (code) => 'holdem.room.' + code;
export const saved = {
  get(code) { try { return JSON.parse(localStorage.getItem(KEY(code)) || 'null'); } catch { return null; } },
  set(code, v) { try { localStorage.setItem(KEY(code), JSON.stringify(v)); } catch { /* 无痕模式等 */ } },
  drop(code) { try { localStorage.removeItem(KEY(code)); } catch { /* 同上 */ } },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 长轮询：每拿到一份更新的状态就交给 onState；连不上就隔一会儿重试，onStatus 报告连接状况
export function connect({ code, token }, { onState, onStatus = () => {} }) {
  let ver = -1;
  let stopped = false;
  let ctrl = null;
  let fails = 0;
  const take = (d) => {
    if (stopped || !d) return;
    if (d.closed || d.left || d.gone) {
      stopped = true;
      ctrl?.abort();
      return onState(d);
    }
    if (d.ver > ver) { // 只要比手上新的：动作的返回值和轮询的结果可能先后到
      ver = d.ver;
      onState(d);
    }
  };
  (async () => {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const d = await call('poll', { code, token, ver }, ctrl.signal);
        if (fails) { fails = 0; onStatus('ok'); }
        take(d);
      } catch (e) {
        if (stopped) return;
        if (e.code === 'no_room') return take({ gone: e.code, message: e.message });
        fails++;
        onStatus('retry', fails);
        await sleep(Math.min(5000, 600 * fails));
      }
    }
  })();
  return {
    take, // 动作请求的返回值也是一份状态
    stop() { stopped = true; ctrl?.abort(); },
  };
}

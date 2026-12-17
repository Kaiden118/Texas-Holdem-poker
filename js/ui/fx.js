// 牌桌动效：筹码在单独的一层里飞（不随牌桌重绘而消失）。
// 系统设置了“减少动态效果”、牌桌没显示、或浏览器不支持 Web Animations 时一律不播。
export function makeFx(table, layer) {
  const calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const on = () => !calm.matches && table.offsetWidth > 0 && typeof layer.animate === 'function';

  // 牌桌坐标系里的点（px，相对牌桌左上角）
  const pct = ([x, y]) => ({ x: (x / 100) * table.offsetWidth, y: (y / 100) * table.offsetHeight });
  function pt(el) {
    const r = el.getBoundingClientRect(), t = table.getBoundingClientRect();
    return { x: r.left + r.width / 2 - t.left, y: r.top + r.height / 2 - t.top };
  }

  // 从 a 飞到 b 的一摞筹码；fade：到终点时淡出（窄屏没有桌面下注位，筹码“推出去”就消失）
  function fly(a, b, { n = 1, delay = 0, dur = 420, color = '#e8e0d0', fade = false } = {}) {
    if (!on()) return;
    for (let k = 0; k < n; k++) {
      const el = document.createElement('span');
      el.className = 'chip';
      el.style.cssText = `--c:${color};left:${a.x}px;top:${a.y}px`;
      layer.appendChild(el);
      const jx = (k - (n - 1) / 2) * 7;
      const anim = el.animate(
        [
          { transform: 'translate(-50%,-50%) scale(.8)', opacity: 0 },
          { transform: `translate(-50%,-50%) translate(${(b.x - a.x) * 0.12}px,${(b.y - a.y) * 0.12}px) scale(1)`, opacity: 1, offset: 0.12 },
          { transform: `translate(-50%,-50%) translate(${b.x - a.x + jx}px,${b.y - a.y}px) scale(1)`, opacity: fade ? 0 : 1 },
        ],
        { duration: dur, delay: delay + k * 55, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' },
      );
      const done = () => el.remove();
      anim.onfinish = done;
      anim.oncancel = done;
    }
  }

  // 让一个常驻元素（底池）跳一下
  function bump(el, delay = 0) {
    if (!on() || !el) return;
    el.animate([{ transform: 'scale(1.3)', filter: 'brightness(1.6)' }, { transform: 'scale(1)', filter: 'none' }], { duration: 450, delay, easing: 'ease-out' });
  }

  const clear = () => layer.replaceChildren();
  return { on, pct, pt, fly, bump, clear };
}

// 牌桌音效：发牌、翻牌、下注、收筹码、过牌敲桌、弃牌、轮到你。
// 浏览器要等用户点一下页面才允许出声，所以第一次点击或按键时才创建 AudioContext。
// SAMPLES 里登记了录音文件就用录音（同一种声音放几个，轮流用，听起来不机械），
// 没有登记、加载失败或浏览器解不了码时，用 Web Audio 现场合成。
// 时刻用 performance.now() 的毫秒数，和牌桌动画同一个时钟，声音和画面对得上。

// 录音来自 Kenney 的 Casino Audio（CC0，见 sounds/LICENSE.txt）。过牌敲桌和“轮到你”不在包里，用合成的。
const files = (base, n) => Array.from({ length: n }, (_, i) => `sounds/${base}-${i + 1}.mp3`);
export const SAMPLES = {
  deal: files('card-slide', 8), // 发出一张牌
  flip: files('card-place', 4), // 翻开、放下一张牌
  fold: files('card-shove', 4), // 把牌推出去
  chip: files('chip-lay', 3), // 放下筹码
  chips: files('chips-stack', 6), // 一摞筹码推出去（全下）
  rake: ['sounds/chips-handle-1.mp3', 'sounds/chips-handle-2.mp3', 'sounds/chips-handle-5.mp3'], // 收进底池、推给赢家
};
// 录音之间响度不一样：按种类再调一下
const GAIN = { deal: 0.45, flip: 0.7, fold: 0.5, chip: 0.8, chips: 0.8, rake: 0.7 };

export function makeSound({ audible = () => true } = {}) {
  let ctx = null, out = null, bus = null, noise = null;
  let on = true;
  const bufs = {};
  const turn = {}; // 每种声音轮到第几个录音

  function unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!ctx) {
      try { ctx = new AC(); } catch { return; }
      out = ctx.createGain();
      out.gain.value = 0.8;
      out.connect(ctx.destination);
      newBus();
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      load();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  // 一起加载；某种声音的录音一个都没加载到，就一直用合成的
  function load() {
    const one = (f) => fetch(f).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status))).then((b) => new Promise((ok, no) => ctx.decodeAudioData(b, ok, no))).catch(() => null);
    for (const [name, list] of Object.entries(SAMPLES)) {
      Promise.all(list.map(one)).then((got) => {
        got = got.filter(Boolean);
        if (got.length) bufs[name] = got;
      });
    }
  }

  // 每手一条总线：换手时把上一手还没响完、排着队的声音一起掐掉
  function newBus() {
    bus = ctx.createGain();
    bus.connect(out);
  }
  function cancel() {
    if (!ctx) return;
    const old = bus;
    old.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    setTimeout(() => old.disconnect(), 200);
    newBus();
  }

  // ---------- 合成 ----------
  function env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  // 一小段滤过的噪声：纸牌摩擦、拍桌、筹码碰撞的“质感”都从这里来
  function hiss(t, { type = 'bandpass', f = 3000, f2 = 0, q = 1, a = 0.004, d = 0.1, peak = 0.5 }) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.Q.value = q;
    flt.frequency.setValueAtTime(f, t);
    if (f2) flt.frequency.exponentialRampToValueAtTime(f2, t + a + d);
    const g = ctx.createGain();
    env(g, t, a, peak, d);
    src.connect(flt).connect(g).connect(bus);
    src.start(t, Math.random() * 0.8, a + d + 0.05);
  }
  function tone(t, { f, f2 = 0, type = 'sine', a = 0.002, d = 0.05, peak = 0.2 }) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + a + d);
    const g = ctx.createGain();
    env(g, t, a, peak, d);
    o.connect(g).connect(bus);
    o.start(t);
    o.stop(t + a + d + 0.05);
  }
  const jit = (x, r) => x * (1 + (Math.random() * 2 - 1) * r);
  // 陶瓷筹码碰一下：很短、很高、带一点“叮”
  function click(t, v) {
    hiss(t, { f: jit(4200, 0.15), q: 9, a: 0.001, d: jit(0.035, 0.3), peak: 0.55 * v });
    tone(t, { f: jit(2900, 0.12), type: 'triangle', d: 0.03, peak: 0.1 * v });
  }
  const SYNTH = {
    // 发出一张牌：快速的“唰”，落桌时轻轻一下
    deal(t, v) {
      hiss(t, { f: 1300, f2: 4200, q: 0.8, a: 0.012, d: 0.11, peak: 0.28 * v });
      hiss(t + 0.1, { type: 'highpass', f: 2500, a: 0.002, d: 0.025, peak: 0.12 * v });
    },
    // 翻开一张牌：短促的“啪”
    flip(t, v) {
      hiss(t, { f: 2600, f2: 1500, q: 1.3, a: 0.003, d: 0.06, peak: 0.4 * v });
      tone(t, { f: 230, f2: 150, d: 0.05, peak: 0.12 * v });
    },
    chip(t, v) {
      click(t, v);
      click(t + jit(0.045, 0.3), 0.7 * v);
    },
    // 一摞筹码推出去、收进底池、推给赢家
    chips(t, v) {
      let x = t;
      for (let i = 0; i < 7; i++) { click(x, v * (1 - i * 0.09)); x += jit(0.035, 0.5); }
    },
    rake(t, v) { SYNTH.chips(t, v); },
    // 过牌：指节敲两下桌子
    knock(t, v) {
      for (const dt of [0, 0.13]) {
        tone(t + dt, { f: 140, f2: 85, a: 0.002, d: 0.09, peak: 0.55 * v });
        hiss(t + dt, { type: 'lowpass', f: 700, a: 0.002, d: 0.05, peak: 0.3 * v });
      }
    },
    // 弃牌：把牌轻轻推出去
    fold(t, v) {
      hiss(t, { f: 900, f2: 2400, q: 0.7, a: 0.02, d: 0.16, peak: 0.18 * v });
    },
    // 轮到你：很轻的两声提示
    turn(t, v) {
      tone(t, { f: 880, a: 0.01, d: 0.3, peak: 0.08 * v });
      tone(t + 0.09, { f: 1318.5, a: 0.01, d: 0.38, peak: 0.06 * v });
    },
  };

  function play(name, { at = performance.now(), vol = 1 } = {}) {
    if (!on || !ctx || ctx.state !== 'running' || document.visibilityState === 'hidden' || !audible()) return;
    const t = ctx.currentTime + Math.max(0, (at - performance.now()) / 1000) + 0.005;
    const list = bufs[name];
    window.__soundLog?.push({ name, at: Math.round(at), vol, rec: !!list }); // 只给自动化测试用：页面上有这个数组才记
    if (list) {
      const k = (turn[name] = ((turn[name] ?? -1) + 1) % list.length);
      const src = ctx.createBufferSource();
      src.buffer = list[k];
      src.playbackRate.value = jit(1, 0.04);
      const g = ctx.createGain();
      g.gain.value = vol * (GAIN[name] ?? 1);
      src.connect(g).connect(bus);
      src.start(t);
    } else SYNTH[name]?.(t, vol);
  }

  return {
    unlock,
    play,
    cancel,
    get on() { return on; },
    setOn(v) { on = !!v; if (!on) cancel(); },
  };
}

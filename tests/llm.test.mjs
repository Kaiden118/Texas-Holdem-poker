import test from 'node:test';
import assert from 'node:assert/strict';
import { timeLimit, brainDecide, THINK_LIMIT_MS } from '../js/ai/llm.js';

const never = (sig, seen) => new Promise(() => { seen && (seen.signal = sig); }); // 永远不回答，也不理 signal

test('大模型每一步限时 15 秒', () => {
  assert.equal(THINK_LIMIT_MS, 15000);
});

test('限时：按时回答就照常返回，出错照常抛出', async () => {
  assert.equal(await timeLimit(async () => 'ok', { ms: 200 }), 'ok');
  await assert.rejects(timeLimit(async () => { throw { code: 'auth' }; }, { ms: 200 }), (e) => e.code === 'auth');
  await assert.rejects(brainDecide('nope', {}, { ms: 200 }), (e) => e.code === 'unknown_brain');
});

test('限时：到点就放弃，并让底层调用停下', async () => {
  const seen = {};
  const t0 = Date.now();
  await assert.rejects(timeLimit((sig) => never(sig, seen), { ms: 60 }), (e) => e.code === 'timeout');
  const took = Date.now() - t0;
  assert.ok(took >= 55 && took < 1000, `用了 ${took}ms`);
  assert.equal(seen.signal.aborted, true);
});

test('限时：点"跳过"立刻放弃，跳过的是 cancelled 不是超时', async () => {
  const ctrl = new AbortController();
  const p = timeLimit((sig) => never(sig), { signal: ctrl.signal, ms: 5000 });
  setTimeout(() => ctrl.abort(), 20);
  const t0 = Date.now();
  await assert.rejects(p, (e) => e.code === 'cancelled');
  assert.ok(Date.now() - t0 < 1000);

  let called = false;
  const done = new AbortController();
  done.abort();
  await assert.rejects(timeLimit(async () => { called = true; }, { signal: done.signal, ms: 5000 }), (e) => e.code === 'cancelled');
  assert.equal(called, false);
});

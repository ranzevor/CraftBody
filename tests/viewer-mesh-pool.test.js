import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewerMeshPool, ViewerMeshPoolError } from '../src/viewer/meshPool.js';

/** @param {string} code */
const hasCode = code => /** @param {unknown} error */ error => error instanceof ViewerMeshPoolError && error.code === code;

function fixture(size = 1, maxQueued = 2) {
  /** @type {any[]} */ const workers = [];
  const pool = createViewerMeshPool({ size, maxQueued, createWorker: () => {
    /** @type {any} */ const worker = { onmessage: null, onerror: null, messages: [], ended: false,
      postMessage(/** @type {unknown} */ value) { this.messages.push(value); }, terminate() { this.ended = true; },
      reply(index = 0) { this.onmessage?.({ data: { schemaVersion: 1, id: this.messages[index].id, type: 'mesh', mesh: { faces: index + 1 } } }); }
    };
    workers.push(worker); return worker;
  } });
  return { pool, workers, run: (key = 'one') => pool.run(key, /** @type {any} */ ({}), []) };
}

test('有界任务池依序分发并在关闭时释放实际Worker', async t => {
  const f = fixture(); t.after(() => f.pool.close()); const first = f.run('one'), second = f.run('two');
  assert.equal(f.workers[0].messages.length, 1); assert.equal(f.pool.inspect().pending, 1);
  f.workers[0].reply(); assert.equal((await first).faces, 1); assert.equal(f.workers[0].messages.length, 2);
  f.workers[0].reply(1); assert.equal((await second).faces, 2);
  f.pool.close(); assert.ok(f.workers.every(worker => worker.ended)); assert.equal(f.pool.inspect().active, 0);
});

test('同一区段替换不应用旧结果，积压上限拒绝多余任务', async t => {
  const f = fixture(1, 1); t.after(() => f.pool.close());
  const first = f.run(), rejected = assert.rejects(first, hasCode('replaced'));
  const next = f.run(); await rejected;
  await assert.rejects(f.run('other'), hasCode('capacity'));
  f.workers[0].reply(); f.workers[0].reply(1); assert.equal((await next).faces, 2);
});

test('旧Worker回调失效，重复崩溃受重启预算约束', async t => {
  const f = fixture(); t.after(() => f.pool.close()); const first = f.run(), old = f.workers[0], late = old.onmessage;
  const failed = assert.rejects(first, hasCode('workerFailed')); old.onerror(); await failed;
  const second = f.run('two'); late({ data: { schemaVersion: 1, id: 2, type: 'mesh', mesh: { faces: 999 } } });
  f.workers[1].reply(); assert.equal((await second).faces, 1);
  f.workers[1].onerror(); f.workers[2].onerror(); assert.equal(f.pool.inspect().closed, true);
  await assert.rejects(f.run(), hasCode('closed'));
});

test('部分创建失败与主动关闭都收敛未完成任务', async () => {
  /** @type {any[]} */ const workers = [];
  assert.throws(() => createViewerMeshPool({ size: 2, createWorker: () => {
    if (workers.length) throw Error('unavailable');
    const worker = /** @type {any} */ ({ onmessage: null, onerror: null, terminate() { this.ended = true; } }); workers.push(worker); return worker;
  } }));
  assert.equal(workers[0].ended, true);
  const f = fixture(), running = f.run(), pending = f.run('two');
  const rejected = [assert.rejects(running, hasCode('closed')), assert.rejects(pending, hasCode('closed'))];
  f.pool.close(); f.pool.close(); await Promise.all(rejected); assert.equal(f.pool.inspect().pending, 0);
});

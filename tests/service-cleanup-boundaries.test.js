import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWorkerEnvironment } from '../src/bootstrap/configuration.js';

/** @param {import('node:test').TestContext} t @param {string} mode */
async function probe(t, mode) {
  const child = spawn(process.execPath, ['tests/helpers/serviceCleanupProbe.js', mode], { cwd: process.cwd(),
    env: createWorkerEnvironment(process.env, process.platform), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    const timer = setTimeout(() => child.kill(), 3000);
    child.stdin.end(); await closed; clearTimeout(timer);
  });
  return await new Promise(/** @param {(value:any)=>void} resolve */ (resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('真实关闭探针超时。')); }, 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); if (!stdout.includes('\n')) reject(new Error('关闭探针没有报告：' + code + ':' + stderr)); });
    child.stderr.on('data', bytes => { stderr += bytes.toString('utf8'); if (stderr.length > 65536) child.kill(); });
    child.stdout.on('data', bytes => {
      stdout += bytes.toString('utf8');
      if (stdout.length > 65536) { child.kill(); reject(new Error('关闭探针输出超限。')); return; }
      if (stdout.includes('\n')) { clearTimeout(timer); try { resolve(JSON.parse(stdout.trim())); } catch (error) { reject(error); } }
    });
  });
}

test('真实启动回调取消并跨过首期限后，HTTP与worker仍必须开始停止', { timeout: 20000 }, async t => {
  const observed = await probe(t, 'startup');
  assert.equal(observed.cleanup.status, 'timeout');
  assert.equal(observed.networkOpen, false);
  assert.equal(observed.workerPid, null);
});

test('真实HTTP管理关闭同步抛错仍返回稳定Promise并关闭监听', { timeout: 20000 }, async t => {
  const observed = await probe(t, 'http');
  assert.equal(observed.threw, false); assert.ok(observed.result);
  assert.equal(observed.result.status, 'failed'); assert.equal(observed.result.connections, 0); assert.equal(observed.networkOpen, false);
});

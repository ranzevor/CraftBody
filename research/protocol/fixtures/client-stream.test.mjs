import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { caseNames } from './client-stream-cases.mjs';

function probe(caseId) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./client-stream-probe.mjs', import.meta.url)), caseId], {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, CRAFTBODY_STREAM_PROBE_FD: '3' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let ready = false;
    let timeout = setTimeout(() => { timedOut = true; child.kill(); }, 10000);
    child.stdio[3].once('data', () => {
      ready = true;
      clearTimeout(timeout);
      timeout = setTimeout(() => { timedOut = true; child.kill(); }, caseId === 'negativeLength' ? 500 : 5000);
    });
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal, timedOut, ready, stdout, stderr });
    });
  });
}

for (const [index, name] of caseNames.entries()) {
  test(name, { timeout: 20000 }, async t => {
    const result = await probe(`case:${index}`);
    assert.equal(result.timedOut, false, '普通流用例必须在期限内退出');
    assert.equal(result.ready, true);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    const observation = JSON.parse(result.stdout);
    assert.equal(observation.stdout, '');
    assert.equal(observation.stderr, '');
    for (const record of observation.value) t.diagnostic(JSON.stringify(record));
  });
}

test('候选表征：负帧长度阻塞处理，探针由外部期限终止', { timeout: 20000 }, async t => {
  const result = await probe('negativeLength');
  assert.equal(result.timedOut, true);
  assert.equal(result.ready, true, '必须证明 Client 已初始化并准备接收输入');
  assert.equal(result.stdout, '');
  t.diagnostic(JSON.stringify({ caseId: 'negative-frame-length', admissionAccepted: false, observation: result,
    findings: ['候选未自行收敛，内存流陷入同步循环'] }));
});

test('候选表征：超长帧 VarInt 被吞错且连接保持打开', { timeout: 20000 }, async t => {
  const result = await probe('overlongLength');
  assert.equal(result.timedOut, false);
  assert.equal(result.ready, true);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  const observed = JSON.parse(result.stdout);
  assert.equal(observed.stdout, '');
  assert.equal(observed.stderr, '');
  assert.deepEqual(observed.value, { packets: [], errors: [], endedBeforeCleanup: 0 });
  t.diagnostic(JSON.stringify({ caseId: 'overlong-frame-varint', admissionAccepted: false,
    observation: observed.value,
    findings: ['超长帧 VarInt 未产生可观察错误或候选关闭'] }));
});

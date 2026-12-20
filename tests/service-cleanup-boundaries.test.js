import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWorkerEnvironment } from '../src/bootstrap/configuration.js';
import { buildWeb } from '../tools/build-web.mjs';
import { createProcessDirectory } from '../src/bootstrap/processDirectory.js';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('父进程回收子进程退出后遗留的编译文件与嵌套资源，重复释放只执行一次',async t=>{
  const owned=await createProcessDirectory();
  t.after(owned.release);
  for(const key of /** @type {const} */(['TEMP','TMP','TMPDIR']))assert.equal(owned.environment[key],owned.directory);
  await mkdir(join(owned.directory,'web'));
  await writeFile(join(owned.directory,'web','app.js'),'');
  await writeFile(join(owned.directory,'compiler.tmp'),'');
  const first=owned.release();
  assert.equal(first,owned.release());
  await first;
  await assert.rejects(lstat(owned.directory),{code:'ENOENT'});
});

/** @param {import('node:test').TestContext} t @param {string} mode */
async function probe(t, mode) {
  const owned=await createProcessDirectory();
  let stop=async()=>{};
  t.after(async()=>{try{await stop();}finally{await owned.release();}});
  const args=['tests/helpers/serviceCleanupProbe.js',mode];
  // 子进程只验证服务启动与停止。构建资源由父进程持有，子进程强制结束也不会遗留构建文件。
  if(mode==='startup')args.push(process.env.CRAFTBODY_TEST_WEB_DIRECTORY??(await buildWeb({outputDirectory:owned.directory})).directory);
  const child = spawn(process.execPath, args, { cwd: process.cwd(),
    env: {...createWorkerEnvironment(process.env, process.platform),...owned.environment}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  const closed = new Promise(resolve => child.once('close', resolve));
  stop=async () => {
    const timer = setTimeout(() => child.kill(), 3000);
    child.stdin.end(); await closed; clearTimeout(timer);
  };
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

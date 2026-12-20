import test from 'node:test';
import assert from 'node:assert/strict';
import { open, mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestFilePrivate } from './helpers/privateFile.js';
import { createProcessDirectory } from '../src/bootstrap/processDirectory.js';
const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL('../src/bootstrap/read-private-secret.ps1', import.meta.url));
/** @param {number|string} input @param {string} [text] */
async function runHelper(input, text) {
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const owned=await createProcessDirectory();
  return new Promise(/** @param {(value:any)=>void} resolve */ (resolve, reject) => {
    const child = spawn(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-File', helper], {
      windowsHide: true, timeout: 15000, stdio: [/** @type {any} */ (input), 'pipe', 'pipe'],
      env: { SystemRoot: root, WINDIR: root, ...owned.environment }
    });
    let output = '', errorOutput = '';
    child.stdout.on('data', part => { output += part; });
    child.stderr.on('data', part => { errorOutput += part; });
    /** @type {Error|undefined} */let failed;
    child.on('error',error=>{failed=error;});
    child.once('close', code => {
      if(failed){reject(failed);return;}
      try { assert.equal(code, 0); assert.equal(errorOutput, ''); resolve(JSON.parse(output)); }
      catch (error) { reject(error); }
    });
    if (text !== undefined) child.stdin?.end(text);
  }).finally(owned.release);
}
test('Windows 辅助程序只接收继承的真实文件句柄，管道中的路径不能触发读取', { skip: !windows }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'CraftBody-Descriptor-')), path = join(directory, "凭据-'$().txt");
  t.after(async () => { await unlink(path); await rmdir(directory); });
  const token = 'descriptor-synthetic-'.repeat(3);
  await writeFile(path, token, { flag: 'wx', mode: 0o600 });
  await makeTestFilePrivate(path);
  assert.deepEqual(await runHelper('pipe', JSON.stringify({ path })), { ok: false, code: 'unavailable' });
  const file = await open(path, 'r');
  try {
    const value = await runHelper(file.fd);
    assert.equal(value.ok, true);
    assert.match(value.identity, /^[0-9a-f]{48}$/);
    const bytes = Buffer.from(value.base64, 'base64');
    try { assert.equal(bytes.toString('utf8'), token); } finally { bytes.fill(0); }
  } finally { await file.close(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
for(const mode of ['resource-completion','resource-completion-nan','operation-begin','operation-begin-nan','queue-terminal-throw','queue-terminal-nan']){
 test('真实资源/操作/队列在时钟故障中有明确终态：'+mode,()=>{
  const result=spawnSync(process.execPath,['tests/fixtures/cleanupClockProbe.mjs',mode],{cwd:new URL('../',import.meta.url),encoding:'utf8',timeout:3000,windowsHide:true});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.equal(result.signal,null);
  assert.deepEqual(JSON.parse(result.stdout.trim()),{mode,passed:true});
 });
}

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { childEnvironment,project } from './survivalServer.js';

// 仅匹配本次测试启动的单角色 CLI、配置文件和唯一直属 Node 进程。保持进程句柄直至退出。
const stopOwnedWorker=String.raw`
$ErrorActionPreference='Stop'
$stage='runner'
try {
$runner=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$PID"
if ($runner.ParentProcessId -ne [int]$env:TEST_RUNNER) { throw '测试进程不匹配。' }
$stage='entry'
$cli=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$env:TEST_CLI"
if (!$cli -or $cli.ParentProcessId -ne $runner.ParentProcessId -or $cli.ExecutablePath -ne $env:TEST_NODE -or
    $cli.CommandLine.Replace('"','') -ne ($env:TEST_NODE+' bin/craftbody.js --config '+$env:TEST_CONFIG)) { throw '启动入口不匹配。' }
$stage='children'
$children=@(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=$env:TEST_CLI AND Name='node.exe'")
if ($children.Count -ne 1) { throw '测试角色进程不唯一。' }
$stage='worker'
$row=$children[0]
if ($row.ExecutablePath -ne $env:TEST_NODE -or $row.CreationDate -lt $cli.CreationDate -or
    $row.CommandLine.Replace('"','') -ne ($env:TEST_NODE+' '+$env:TEST_WORKER)) { throw '测试角色入口不匹配。' }
$stage='handle'
$child=[System.Diagnostics.Process]::GetProcessById($row.ProcessId)
try {
  $null=$child.Handle
  $current=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($row.ProcessId)"
  if (!$current -or $current.CreationDate -ne $row.CreationDate -or $current.ParentProcessId -ne $cli.ProcessId -or
      $current.CommandLine -cne $row.CommandLine -or $child.HasExited) { throw '测试角色已经更换。' }
  $stage='exit'
  $child.Kill()
  if (!$child.WaitForExit(5000)) { throw '测试角色未退出。' }
} finally { $child.Dispose() }
} catch {
  [Console]::Error.WriteLine($stage+' '+$_.Exception.GetType().Name+' '+$_.InvocationInfo.ScriptLineNumber)
  exit 1
}
`;

/** @param {import('node:child_process').ChildProcess} cli @param {string} directory */
export async function crashFixtureWorker(cli,directory){
  const config=join(directory,'client-recovery.json'),worker=join(project,'src','bootstrap','worker.js');
  assert.ok(cli.pid&&cli.pid!==process.pid&&cli.exitCode===null&&cli.signalCode===null);
  assert.deepEqual(cli.spawnargs,[process.execPath,'bin/craftbody.js','--config',config]);
  if(process.platform==='win32'){
    const env=childEnvironment(directory);assert.ok(env.SystemRoot);
    await promisify(execFile)(join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-Command',stopOwnedWorker],{
        cwd:directory,windowsHide:true,timeout:30000,env:{...env,LOCALAPPDATA:directory,APPDATA:directory,
          PSModulePath:join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','Modules'),
          PSModuleAnalysisCachePath:join(directory,'module-cache'),TEST_RUNNER:String(process.pid),TEST_CLI:String(cli.pid),
          TEST_NODE:process.execPath,TEST_WORKER:worker,TEST_CONFIG:config}
      }).catch(error=>{
        const reason=String(error.stderr).trim();
        throw new Error('核验或停止本次测试角色失败。'+(/^[a-z]+ \w+ \d+$/.test(reason)?reason:error.code));
      });
    return;
  }
  assert.equal(process.platform,'linux');
  const children='/proc/'+cli.pid+'/task/'+cli.pid+'/children';
  const child=(await readFile(children,'utf8')).trim();
  assert.match(child,/^[1-9]\d*$/);
  const pid=Number(child);
  assert.ok(Number.isSafeInteger(pid)&&pid>1&&pid!==cli.pid&&pid!==process.pid);
  assert.equal(await readlink('/proc/'+child+'/exe'),process.execPath);
  assert.deepEqual((await readFile('/proc/'+child+'/cmdline','utf8')).split('\0'),[process.execPath,worker,'']);
  assert.equal((await readFile(children,'utf8')).trim(),child);
  assert.ok(cli.exitCode===null&&cli.signalCode===null);
  process.kill(pid,'SIGKILL');
}

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testRecovery(g){
  await g.scenario('生存角色进程意外退出后重新登录，旧排列不重发，旧排队项保留原回执',async()=>{
    await g.reset();
    const role=async()=>(await g.call('get_game_context',{intent:'roles'})).data.roles[0];
    const {roleRef}=await role();
    assert.equal(g.connections(),1);
    const uri='craftbody://events/'+encodeURIComponent(roleRef);
    await g.eventResource('subscribe',uri);
    const move={intent:'arrange',roleRef,layout:[{slot:9,item:'bread',count:2},{slot:36,count:0}]};
    const back={intent:'arrange',roleRef,layout:[{slot:9,count:0},{slot:36,item:'bread',count:2}]};
    await g.set(36,'bread',2);
    const before=g.wire.click;
    const ref=await g.start('manage_inventory',move,'arranged');
    const first=await g.done(ref);
    assert.equal(first.outcome,'achieved');assert.equal(first.data.sentToServer,true);
    assert.ok(g.wire.click>before);assert.equal(await g.slot(9,'bread'),2);assert.equal(await g.slot(36,'bread'),0);
    const clicks=g.wire.click;
    const busy=await g.start('wait_for',{intent:'duration',durationMs:60000,timeoutMs:90000,roleRef},'busy');
    const queued=await g.start('manage_inventory',back,'queued');
    const status=async(/** @type {string} */ operationRef)=>
      (await g.call('inspect_operations',{intent:'status',operationRef,roleRef})).data.operation.state;
    assert.equal(await status(busy),'running');assert.equal(await status(queued),'queued');
    const records=()=>g.updates.map(row=>row._meta.craftbodyEvent).filter(Boolean);
    const started=()=>records().find(row=>row.type==='ACTION_STARTED'&&row.data.operation.ref===busy);
    await g.wait(()=>!!started());
    const cursor=started().cursor;
    assert.ok(records().some(row=>row.type==='ACTION_SETTLED'&&row.data.operation.ref===ref));
    await g.crashWorker();
    await g.wait(async()=>g.connections()>=2&&(await role()).ready,45000);
    assert.equal(g.connections(),2);assert.equal((await role()).roleRef,roleRef);
    await g.wait(()=>g.updates.some(row=>row._meta.craftbodyEvents?.status==='recovery'));
    assert.equal(g.updates.filter(row=>row._meta.craftbodyEvents?.status==='recovery').length,1);
    await assert.rejects(g.eventResource('subscribe',uri,cursor),/-32003/);
    const snapshot=JSON.parse((await g.eventResource('read',uri)).contents[0].text);
    assert.equal(snapshot.roles[0].roleRef,roleRef);assert.deepEqual(snapshot.operations[0].operations,[]);
    await g.eventResource('subscribe',uri,snapshot.cursor);
    assert.equal((await g.call('get_game_context',{intent:'player',roleRef})).data.player.gameMode,'survival');
    await g.sync(9,'bread',2);await g.sync(36,null,0);
    assert.equal(await g.start('manage_inventory',move,'arranged'),ref);
    assert.equal(await g.start('manage_inventory',back,'queued'),queued);
    assert.equal((await g.recover('queued')).ref,queued);
    assert.equal((await g.recover('busy')).ref,busy);
    for(const operationRef of [ref,busy,queued])
      await g.unconfirmed('inspect_operations',{intent:'status',operationRef,roleRef},'old-'+operationRef);
    await g.afterTicks();
    assert.equal(g.wire.click,clicks);assert.equal(await g.slot(9,'bread'),2);assert.equal(await g.slot(36,'bread'),0);
    const fresh=await g.start('manage_inventory',back,'fresh');
    assert.notEqual(fresh,queued);
    await g.wait(()=>records().some(row=>row.type==='ACTION_SETTLED'&&row.data.operation.ref===fresh));
    assert.ok(records().every(row=>row.data.operation?.ref!==queued));
    assert.ok(records().every(row=>row.type!=='ACTION_SETTLED'||row.data.operation.ref!==busy));
    await g.eventResource('unsubscribe',uri);
    const final=await g.done(fresh);
    assert.equal(final.outcome,'achieved');assert.equal(final.data.sentToServer,true);assert.ok(g.wire.click>clicks);
    assert.equal(await g.slot(9,'bread'),0);assert.equal(await g.slot(36,'bread'),2);assert.equal(g.connections(),2);
  });
}

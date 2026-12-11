import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {loadConfiguration,createWorkerEnvironment,createWorkerConfigurationContract} from '../src/bootstrap/configuration.js';

test('真实配置加载按CLI、白名单环境、文件、默认值覆盖；路径基于配置目录',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'craftbody-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(resolve(dir,'settings'));const file=resolve(dir,'settings','runtime.json');
 await writeFile(file,JSON.stringify({schemaVersion:1,minecraft:{port:25566},logging:{level:'warn'},storage:{dataRoot:'records'}}));
 const loaded=await loadConfiguration({cwd:dir,env:{CRAFTBODY_CONFIG:'settings/runtime.json',CRAFTBODY_MINECRAFT_PORT:'25567',CRAFTBODY_LOG_LEVEL:'error',IGNORED_SECRET:'fixture'},argv:['--minecraft-port','25568']});
 assert.equal(loaded.config.minecraft.port,25568);assert.equal(loaded.config.logging.level,'error');
 assert.equal(loaded.config.storage.dataRoot,resolve(dir,'settings','records'));assert.equal(loaded.config.minecraft.gameVersion,'1.21.1');
 assert.equal(loaded.source.configPath,file);assert.match(loaded.source.fileSha256,/^[0-9a-f]{64}$/);
 assert.deepEqual(loaded.source.overrides,{'minecraft-port':'commandLine','log-level':'environment'});
 assert.equal(JSON.stringify(loaded).includes('IGNORED_SECRET'),false);assert.ok(Object.isFrozen(loaded.config.minecraft));
});

test('CLI配置选择覆盖环境路径；不隐式读取同目录配置或进程环境',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'craftbody-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(resolve(dir,'runtime.json'),JSON.stringify({schemaVersion:1,minecraft:{port:25566}}));
 const empty=await loadConfiguration({cwd:dir});assert.equal(empty.config.minecraft.port,25565);assert.equal(empty.source.configPath,null);
 const selected=await loadConfiguration({cwd:dir,env:{CRAFTBODY_CONFIG:'missing.json'},argv:['--config=runtime.json','--data-root','data']});
 assert.equal(selected.config.minecraft.port,25566);assert.equal(selected.config.storage.dataRoot,resolve(dir,'data'));
 assert.ok(Object.isFrozen(selected.source.overrides));assert.notEqual(selected.source.effectiveSha256,empty.source.effectiveSha256);
});

test('空覆盖、非法端口、未知/重复CLI和非法文件不会被高优先级隐藏',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'craftbody-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const argv of [['--web-port',''],['--web-port','1.0'],['--minecraft-port','0'],['--web-port','65536'],['--web-port','01'],['--config'],['--safety-window','9000'],['--log-level','info','--log-level','warn']])await assert.rejects(loadConfiguration({cwd:dir,argv}));
 for(const env of [{CRAFTBODY_LOG_LEVEL:''},{CRAFTBODY_CONFIG:''},{CRAFTBODY_MINECRAFT_PORT:' 25565'}])await assert.rejects(loadConfiguration({cwd:dir,env,argv:['--minecraft-port','25565']}));
 await writeFile(resolve(dir,'invalid.json'),JSON.stringify({schemaVersion:1,minecraft:{port:'wrong'}}));
 await assert.rejects(loadConfiguration({cwd:dir,argv:['--config','invalid.json','--minecraft-port','25565']}));
 await writeFile(resolve(dir,'broken.json'),'{');await assert.rejects(loadConfiguration({cwd:dir,argv:['--config','broken.json']}));
 await writeFile(resolve(dir,'huge.json'),' '.repeat(1048577));await assert.rejects(loadConfiguration({cwd:dir,argv:['--config','huge.json']}),/1MiB/);
 await assert.rejects(loadConfiguration({cwd:'relative'}),/绝对/);
});

test('启动配置仅投影单Bot；worker环境丢弃凭据与Node注入变量',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'craftbody-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(resolve(dir,'runtime.json'),JSON.stringify({schemaVersion:1,bots:[{name:'A',username:'Alice'},{name:'B',username:'Bobby'}]}));
 const {config}=await loadConfiguration({cwd:dir,argv:['--config','runtime.json']});
 const a=createWorkerConfigurationContract(config,'A');assert.equal(a.bot.username,'Alice');assert.equal(JSON.stringify(a).includes('Bobby'),false);
 const win=createWorkerEnvironment({systemroot:'C:/Windows',TEMP:'C:/Temp',NODE_OPTIONS:'--require unsafe',ACCESS_TOKEN:'fixture',CRAFTBODY_CONFIG:'parent.json',PATH:'secret'},'win32');
 assert.deepEqual(win,{SystemRoot:'C:/Windows',TEMP:'C:/Temp'});assert.ok(Object.isFrozen(win));
 assert.deepEqual(createWorkerEnvironment({LANG:'C.UTF-8',NODE_OPTIONS:'unsafe',HOME:'/private'},'linux'),{LANG:'C.UTF-8'});
 assert.throws(()=>createWorkerConfigurationContract(config,'unknown'));
});

test('显式null配置不能回退默认值，CLI覆盖也不能隐藏非法文件',async t=>{
 const dir=await mkdtemp(resolve(tmpdir(),'craftbody-config-null-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(resolve(dir,'null.json'),'null');
 await assert.rejects(loadConfiguration({cwd:dir,argv:['--config','null.json']}));
 await assert.rejects(loadConfiguration({cwd:dir,argv:['--config','null.json','--minecraft-port','25565']}));
});

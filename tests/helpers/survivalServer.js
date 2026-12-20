import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { acquireTestEnvironmentLease, TestEnvironmentLeaseError } from '../../tools/lib/test-environment-lease.mjs';
import { readViewerArchive } from '../../tools/lib/viewer-archive.mjs';

export const project = fileURLToPath(new URL('../../',import.meta.url));
export const player = 'CraftBody_Test';
const host = '127.0.0.1';
const seed = '7673955';
const storage = join(project,'var');

/** 按服务端清单使用预先解出的原件。Java 不在原件目录启动或解压。
 * @param {string} jar @param {string} libraries */
async function classpath(jar,libraries){
  const bytes=await readFile(jar);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb');
  const archive=readViewerArchive(bytes);
  /** @param {string} name */
  function read(name){
    const data=archive.read(name);
    assert.ok(data,name);
    return data.toString('utf8').trim();
  }
  const version=JSON.parse(read('version.json'));
  assert.deepEqual([version.id,version.protocol_version,version.world_version,version.java_version],['1.21.1',767,3955,21]);
  assert.equal(read('META-INF/main-class'),'net.minecraft.server.Main');
  const files=[];
  for(const group of ['versions','libraries']){
    for(const row of read('META-INF/'+group+'.list').split(/\r?\n/)){
      const [digest,,name]=row.split('\t');
      const path=resolve(libraries,group,name);
      assert.ok(!path.includes(delimiter)&&!relative(libraries,path).startsWith('..'));
      assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'),digest,name);
      files.push(path);
    }
  }
  return files.join(delimiter);
}

/** @param {import('node:net').Server} server */
export async function loopback(server){
  await new Promise(/** @param {(value?:void)=>void} done */(done,reject)=>{
    server.once('error',reject);
    server.listen(0,host,()=>{server.off('error',reject);done();});
  });
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  return address.port;
}

/** @param {string} directory */
export function childEnvironment(directory){
  /** @type {NodeJS.ProcessEnv} */
  const result={TEMP:directory,TMP:directory,TMPDIR:directory,NODE_DISABLE_COMPILE_CACHE:'1'};
  for(const key of ['SystemRoot','WINDIR','COMSPEC','PATHEXT','LANG','LC_ALL','TZ']){
    if(process.env[key])result[key]=process.env[key];
  }
  return result;
}

/** 启动、运行与退出可以先后失败。清理必须执行，保留最初的运行错误。
 * @param {()=>Promise<void>} run @param {()=>Promise<void>} finish */
async function withCleanup(run,finish){
  try{await run();}
  catch(error){
    try{await finish();}
    catch(cleanup){
      if(error!==cleanup)throw new AggregateError([error,cleanup],'专服运行及收尾均失败。',{cause:error});
    }
    throw error;
  }
  await finish();
}

/** 启动失败和终止失败都可能先发出 error。只有 close 表示子进程和管道都已结束。
 * @param {import('node:child_process').ChildProcessWithoutNullStreams} child */
export function ownProcess(child){
  /** @type {Error|null} */let failure=null;
  let exited=false;
  /** @param {unknown} error */
  function record(error){failure??=error instanceof Error?error:new Error('子进程异常。',{cause:error});}
  const closed=new Promise(/** @param {(code:number|null)=>void} finish */(finish,reject)=>{
    child.on('error',record);
    child.once('close',code=>{
      exited=true;
      if(failure)reject(failure);
      else finish(code);
    });
  });
  void closed.catch(()=>{});
  for(const stream of [child.stdin,child.stdout,child.stderr])stream.on('error',record);
  function kill(){
    if(exited)return;
    try{child.kill();}catch(error){record(error);}
  }
  /** @type {Promise<void>|null} */let stopping=null;
  function stop(command='',expectedCode=0){
    return stopping??=(async()=>{
      const timeout=setTimeout(kill,30000);
      try{
        try{if(!exited&&!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.end(command);}
        catch(error){record(error);kill();}
        assert.equal(await closed,expectedCode,'进程退出码与预期不符。');
      }finally{clearTimeout(timeout);}
    })();
  }
  return {closed,stop,kill};
}

/** @param {string} directory */
function size(directory){
  let bytes=0;
  for(const name of fs.readdirSync(directory)){
    const path=join(directory,name);
    const entry=fs.lstatSync(path);
    if(entry.isDirectory())bytes+=size(path);
    else if(entry.isFile())bytes+=Math.ceil(entry.size/4096)*4096;
    else throw new Error('专服目录出现链接或其他非普通文件。');
  }
  return bytes;
}

/** 世界存档和 Java 临时套接字可能连续轮换。每次都核对租约目录身份并完整重计。
 * @param {string} directory @param {import('node:fs').BigIntStats} identity */
export function measureSurvivalDirectory(directory,identity){
  for(let attempt=0;;attempt++){
    try{
      const root=fs.lstatSync(directory,{bigint:true});
      assert.ok(root.isDirectory()&&root.dev===identity.dev&&root.ino===identity.ino&&root.birthtimeNs===identity.birthtimeNs,
        '专服临时目录身份改变。');
      return size(directory);
    }catch(error){
      const code=/** @type {NodeJS.ErrnoException} */(error).code;
      if(code==='ENOENT'&&attempt<5)continue;
      if(attempt===0&&code&&['ENOTDIR','EPERM','EACCES','EBUSY'].includes(code))continue;
      throw error;
    }
  }
}

/** @param {number} port @param {boolean} paired */
function properties(port,paired){
  // 石台下使用稳定的泥土层，避免被覆盖的草方块随机退化使同一区块的连续查询过期。
  const generator={layers:[{block:'minecraft:bedrock',height:1},{block:'minecraft:dirt',height:79}],biome:'minecraft:plains',features:false,lakes:false,structure_overrides:[]};
  return ['server-ip='+host,'server-port='+port,'online-mode=false','enforce-secure-profile=false','enable-rcon=false',
    'enable-query=false','enable-status=false','level-name=fixture','level-seed='+seed,'level-type=minecraft:flat',
    'generator-settings='+JSON.stringify(generator),'generate-structures=false','gamemode=survival','difficulty=normal',
    'pvp=false','max-players='+(paired?2:1),'spawn-protection=0','view-distance=2','simulation-distance=3',
    'network-compression-threshold=-1','sync-chunk-writes=true','max-world-size=128','allow-flight=false',
    'motd=CraftBody-'+randomBytes(8).toString('hex'),''].join('\n');
}

/** @param {string} directory @param {string} java @param {string} classes @param {number} port @param {boolean} paired */
async function launch(directory,java,classes,port,paired){
  const env=childEnvironment(directory);
  const options=['-XX:-UsePerfData','-XX:-CreateCoredumpOnCrash','-XX:ActiveProcessorCount=2','-XX:+UseSerialGC',
    '-Xms128m','-Xmx640m','-Djava.awt.headless=true','-Dfile.encoding=UTF-8','-Duser.language=en','-Duser.country=US',
    '-Duser.home='+directory,'-Djava.io.tmpdir='+directory,'-XX:ErrorFile='+join(directory,'hs_err_pid%p.log')];
  const check=spawn(java,[...options,'-version'],{cwd:directory,env,windowsHide:true});
  const checked=ownProcess(check);
  let version='';
  check.stderr.on('data',bytes=>{version+=bytes;});
  await checked.stop();
  assert.match(version,/version "21[."]/);
  await writeFile(join(directory,'server.properties'),properties(port,paired),{flag:'wx'});
  await writeFile(join(directory,'eula.txt'),'eula=true\n',{flag:'wx'});
  const child=spawn(java,[...options,'-cp',classes,'net.minecraft.server.Main','nogui'],{cwd:directory,env,windowsHide:true});
  const owner=ownProcess(child);
  let last='',ready=false,startupFailure='';
  /** 末行通常只有 Java 线程入口，另保留启动失败的异常类型。
   * @param {string} line */
  function observeStartup(line){
    if(ready)return;
    const type=line.match(/\b[A-Za-z][A-Za-z0-9_$]*(?:Exception|Error)\b/);
    if(type)startupFailure=type[0];
    if(line.includes('FAILED TO BIND TO PORT'))startupFailure='BindException';
  }
  /** @type {((line:string)=>void)|null} */let accept=null;
  /** @type {((cause:Error)=>void)|null} */let fail=null;
  /** @type {Error|null} */let terminal=null;
  /** @param {Error} error */
  function failed(error){terminal??=error;fail?.(terminal);}
  child.on('error',failed);
  child.stdin.on('error',failed);
  child.stderr.on('error',failed);
  void owner.closed.then(()=>failed(new Error('服务器提前退出。'+(startupFailure||last))),failed);

  /** 使用只读 list 作为同一服务器线程的命令边界，避免靠固定延时截取控制台输出。
   * @param {string} command */
  async function command(command){
    if(terminal)throw terminal;
    if(!ready||accept||child.exitCode!==null||/[\r\n]/.test(command))throw new Error('专服命令状态无效。');
    let result='';
    return new Promise(/** @param {(text:string)=>void} done */(done,reject)=>{
      const timer=setTimeout(()=>fail?.(new Error('专服控制台未回应。'+command+' '+last)),10000);
      function close(){clearTimeout(timer);accept=null;fail=null;}
      fail=error=>{close();reject(error);};
      accept=line=>{
        if(/There are \d+ of a max of \d+ players online/.test(line)){close();done(result.trim());}
        else if(line.includes('Server thread/'))result+=line.replace(/^.*?\]: /,'')+'\n';
      };
      try{child.stdin.write(command+'\nlist\n');}
      catch(error){close();reject(error);}
    });
  }

  async function start(){
    if(terminal)throw terminal;
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('error',failed);
    lines.on('line',line=>{
      observeStartup(line);last=line.slice(-320);
      if(line.includes('Done (')&&line.includes('For help'))ready=true;
      accept?.(line);
    });
    child.stderr.on('data',bytes=>{const line=bytes.toString();observeStartup(line);last=line.slice(-320);});
    if(!ready)await new Promise(/** @param {(value?:void)=>void} done */(done,reject)=>{
      const timer=setTimeout(()=>fail?.(new Error('专服启动超时。'+last)),120000);
      function close(){clearTimeout(timer);accept=null;fail=null;}
      fail=error=>{close();reject(error);};
      accept=()=>{if(ready){close();done();}};
      if(child.exitCode!==null)fail(new Error('Java 已退出。'+last));
    });
    assert.match(await command('seed'),new RegExp('\\['+seed+'\\]'));
    assert.match(await command('difficulty'),/normal/i);
    for(const rule of ['doDaylightCycle false','doWeatherCycle false','doMobSpawning false','mobGriefing false',
      'naturalRegeneration false','spawnChunkRadius 0','spawnRadius 0','doTileDrops true','keepInventory true']){
      const [key,value]=rule.split(' ');
      await command('gamerule '+rule);
      assert.ok((await command('gamerule '+key)).endsWith(value),key);
    }
    await command('forceload add 8 8');
    await command('fill 2 16 2 14 16 14 minecraft:stone');
    await command('setworldspawn 8 17 8');
    await command('time set day');
    process.stdout.write('Java 21 / 1.21.1 / 767 / 3955 专用生存世界已启动。\n');
  }
  async function stop(){
    try{await owner.stop('stop\n');}
    catch(error){throw new Error('专服未正常退出。'+last,{cause:error});}
  }
  return {command,start,stop,kill:owner.kill};
}

/** 只释放本次独占创建的锁根。锁文件的删除权始终在正式租约中。
 * @param {string} parent @param {()=>Promise<void>} run */
export async function withSurvivalLease(parent,run){
  const lockRoot=join(parent,'survival-lease');
  await mkdir(lockRoot);
  const created=await lstat(lockRoot,{bigint:true});
  assert.ok(created.isDirectory());
  /** @type {Awaited<ReturnType<typeof acquireTestEnvironmentLease>>|null} */let lease=null;
  /** @type {{error:unknown}|null} */let failure=null;
  try{
    lease=await acquireTestEnvironmentLease({lockRoot,environmentRef:'craftbody-survival-1.21.1',usernames:[player]});
    assert.equal(lease.inspect().complete,true);
    await run();
  }catch(error){failure={error};}

  // 只有获取阶段的异常可提供本次回滚凭据。运行回调抛出的其他租约不能代替持有者。
  const acquisition=!lease&&failure?.error instanceof TestEnvironmentLeaseError?failure.error:null;
  const owned=lease??acquisition?.recoveryLease;
  if(owned){
    let cleanup=acquisition?.cleanup??await owned.release();
    if(cleanup.status==='retained'&&cleanup.reason==='releaseFailed')cleanup=await owned.release();
    if(cleanup.status!=='released'){
      if(acquisition?.cleanup?.reason===cleanup.reason)throw acquisition;
      throw new TestEnvironmentLeaseError(acquisition?.code??'releaseFailed','专服测试租约仍由本次运行持有。',
        failure?.error,cleanup,owned);
    }
    if(acquisition)failure={error:new TestEnvironmentLeaseError(acquisition.code,acquisition.message,acquisition.cause,cleanup)};
  }
  await withCleanup(async()=>{if(failure)throw failure.error;},async()=>{
    for(const name of ['accounts','environments','']){
      const current=await lstat(lockRoot,{bigint:true});
      assert.ok(current.isDirectory()&&current.ino===created.ino&&current.dev===created.dev&&current.birthtimeNs===created.birthtimeNs);
      const path=join(lockRoot,name);
      try{
        assert.ok((await lstat(path)).isDirectory());
        await rmdir(path);
      }catch(error){
        if(!name||lease||/** @type {NodeJS.ErrnoException} */(error).code!=='ENOENT')throw error;
      }
    }
  });
}

/** @typedef {{directory:string,port:number,command:(command:string)=>Promise<string>}} LocalServer */
/** @param {string[]} args @param {(server:LocalServer)=>Promise<void>} run @param {boolean} [paired] */
export async function withSurvivalServer(args,run,paired=false){
  const [accept,java,jar,libraries]=args;
  assert.ok(args.length===4&&accept==='--eula-accepted','需要已接受 EULA 的专服测试授权、Java 21、服务端 JAR 和已解出的依赖目录。');
  const classes=await classpath(resolve(jar),resolve(libraries));
  assert.equal(relative(storage,await realpath(storage)),'');
  assert.ok((await lstat(storage)).isDirectory());
  await withSurvivalLease(storage,async()=>{
    const directory=await mkdtemp(join(storage,'game-'));
    const identity=await lstat(directory,{bigint:true});
    let peak=0;
    /** @type {Error|null} */let measurementFailure=null;
    await withCleanup(async()=>{
      const local=createServer();
      const port=await loopback(local);
      await new Promise(/** @param {(value?:void)=>void} done */done=>local.close(()=>done()));
      const server=await launch(directory,resolve(java),classes,port,paired);
      function measure(){
        if(measurementFailure)return;
        try{
          peak=Math.max(peak,measureSurvivalDirectory(directory,identity));
          if(peak>16*1024*1024)measurementFailure=new Error('专服临时目录超过 16 MiB。');
        }catch(error){measurementFailure=new Error('无法完整核对专服临时目录。',{cause:error});}
        if(measurementFailure)server.kill();
      }
      const monitor=setInterval(measure,500);
      await withCleanup(async()=>{
        await server.start();
        await run({directory,port,command:server.command});
      },()=>withCleanup(server.stop,async()=>{
        clearInterval(monitor);
        measure();
        process.stdout.write('专服临时目录采样最大值（按 4 KiB 计） '+peak+' B\n');
        if(measurementFailure)throw measurementFailure;
      }));
    },async()=>{
      const actual=await realpath(directory),now=await lstat(directory,{bigint:true});
      assert.ok(now.isDirectory()&&identity.dev===now.dev&&identity.ino===now.ino&&identity.birthtimeNs===now.birthtimeNs&&
        relative(storage,dirname(actual))===''&&/^game-[a-zA-Z0-9]{6}$/.test(relative(storage,actual)));
      await rm(actual,{recursive:true,maxRetries:5,retryDelay:200});
    });
  });
  process.stdout.write('专服测试租约已释放。\n');
}

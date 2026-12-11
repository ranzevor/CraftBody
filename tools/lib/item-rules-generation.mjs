import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { localItemRulesPath } from '../../src/rules/localItemData.js';
import { itemDefaultsManifest, itemDataIdentity, projectRoot, verifyItemDataFile } from './item-defaults-checks.mjs';
import { canonicalItemData, itemDefaultsSnapshot } from './item-defaults-source.mjs';
import { itemNamesManifest } from './item-names-checks.mjs';
import { itemNamesSnapshot } from './item-names-source.mjs';
import { readViewerArchive } from './viewer-archive.mjs';

/** @param {readonly string[]} argv @param {readonly string[]} allowed */
export function parseLocalItemArgs(argv, allowed) {
  /** @type {Record<string,string>} */ const args = Object.create(null);
  for (let index = 0; index < argv.length;) {
    const key = argv[index++], value = argv[index++];
    if (!allowed.includes(key) || !value || value.startsWith('--') || Object.hasOwn(args,key)) throw new Error('输入路径选项无效或重复：' + key);
    args[key] = resolve(value);
  }
  return args;
}

/** @param {Buffer} bytes @param {{bytes:number,sha256:string}} expected @param {string} name */
function checkBytes(bytes,expected,name) {
  assert.deepEqual(itemDataIdentity(bytes),{bytes:expected.bytes,sha256:expected.sha256},name+' 与 Minecraft Java 1.21.1 固定摘要不符。');
  return bytes;
}

/** 接受平铺目录和游戏启动器的 Maven 目录。编译、执行只采用清单固定的 JAR。
 * @param {string} directory @param {{file:string,bytes:number,sha256:string}[]} records */
function libraryClasspath(directory,records) {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error('找不到游戏依赖目录，请用 --libraries 指定本地 Minecraft 1.21.1 libraries。');
  const expected = new Map(records.map(row=>[row.file,row]));
  /** @type {Map<string,string>} */ const located = new Map();
  function walk(/** @type {string} */ parent) {
    for (const entry of readdirSync(parent,{withFileTypes:true})) {
      const file = join(parent,entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && expected.has(entry.name) && !located.has(entry.name)) {
        const spec = /** @type {typeof records[number]} */ (expected.get(entry.name));
        if (statSync(file).size !== spec.bytes) continue;
        const actual = itemDataIdentity(readFileSync(file));
        if (actual.bytes === spec.bytes && actual.sha256 === spec.sha256) located.set(entry.name,file);
      }
    }
  }
  walk(directory);
  return records.flatMap(row=>{
    const file=located.get(row.file);
    if (file) return [file];
    // 此离线探针不触发 Linux 原生网络传输，其他系统的启动器可省略这两个可选原生包。
    if (/^netty-transport-native-epoll-4\.1\.97\.Final-linux-(?:aarch_64|x86_64)\.jar$/.test(row.file)) return [];
    throw new Error('缺少或摘要不匹配的本地 Minecraft 依赖：'+row.file+'。请核对 --libraries。');
  });
}

/** @param {string} name @param {string|undefined} configured */
function executable(name,configured) {
  if (configured) return configured;
  const home=process.env.JAVA_HOME, bin=process.platform==='win32'?name+'.exe':name;
  return home?resolve(home,'bin',bin):bin;
}

/** @param {Record<string,string>} args */
export function generateItemDefaults(args) {
  if (!args['--client']) throw new Error('请用 --client 指定自备的 Minecraft Java 1.21.1 客户端 JAR。');
  if (process.version !== 'v22.15.0') throw new Error('物品数据生成要求 Node 22.15.0。');
  const fixed=itemDefaultsManifest(), client=args['--client'];
  const clientBytes=verifyItemDataFile(client,fixed.client);
  if (args['--mappings']) verifyItemDataFile(args['--mappings'],fixed.mappings);
  const libraries=libraryClasspath(args['--libraries']??resolve(dirname(client),'..','..','libraries'),fixed.libraries);
  const java=executable('java',args['--java']), javac=executable('javac',args['--javac']);
  const tempRoot=realpathSync(tmpdir()), scratch=mkdtempSync(join(tempRoot,'craftbody-item-probe-'));
  /** @type {Record<string,string>} */ const env=Object.create(null);
  for (const key of ['SystemRoot','WINDIR','COMSPEC','PATHEXT','PATH','TEMP','TMP','TMPDIR','LANG','LC_ALL','TZ']) {
    const val=process.env[key]; if(val!==undefined) env[key]=val;
  }
  /** @param {string} op @param {string} program @param {string[]} flags */
  function run(op,program,flags) {
    const result=spawnSync(program,flags,{cwd:scratch,env,timeout:60000,maxBuffer:4*1024*1024,windowsHide:true,stdio:['ignore','pipe','pipe']});
    if (result.error || result.status!==0) throw new Error(op+' 失败，请核对 Java 21、可使用 --release 21 的 javac 及游戏依赖。');
    return result.stdout.toString('utf8');
  }
  try {
    if (!/^(?:openjdk|java) 21(?:[. ]|$)/.test(run('Java 版本核对',java,['--version']))) throw new Error('需要 Java 21，请使用 --java 指定该版本。');
    const classpath=[scratch,client,...libraries].join(delimiter);
    run('物品探针编译',javac,['-J-Xmx256m','--release','21','-encoding','UTF-8','-cp',classpath,'-d',scratch,resolve(projectRoot,fixed.probe.path)]);
    const stdout=run('物品原型读取',java,['-Xms64m','-Xmx512m','-cp',classpath,'craftbody.research.ItemDefaultsProbe']);
    const rows=stdout.split(/\r?\n/).filter(s=>s.startsWith('{'));
    if (rows.length!==1) throw new Error('Java 探针没有返回一份完整原型观察。');
    const observed=JSON.parse(rows[0]);
    const reference=checkBytes(Buffer.from(JSON.stringify(canonicalItemData(observed))+'\n'),fixed.reference,'本地原型观察');
    const prototypes=checkBytes(itemDefaultsSnapshot(observed),fixed.output,'默认组件表');
    return {clientBytes,reference,prototypes};
  } finally {
    if (realpathSync(scratch)!==scratch || dirname(scratch)!==tempRoot || !basename(scratch).startsWith('craftbody-item-probe-')) throw new Error('临时探针目录已改变。');
    rmSync(scratch,{recursive:true,force:false,maxRetries:3,retryDelay:100});
  }
}

/** @param {string} path @param {number} max */
function boundedInput(path,max) {
  const stat=statSync(path);
  if (!stat.isFile() || stat.size<1 || stat.size>max) throw new Error('本地语言或版本文件大小无效。');
  return readFileSync(path);
}

/** @param {Record<string,string>} args @param {Buffer} prototypes @param {Buffer} [client] */
export function generateItemNames(args,prototypes,client) {
  const fixed=itemNamesManifest();
  if (!args['--chinese']) throw new Error('请用 --chinese 指定启动器已安装的 1.21.1 简体中文语言文件。');
  const chinese=boundedInput(args['--chinese'],2*1024*1024);
  const candidates=[{chinese:fixed.chinese,assetIndex:fixed.assetIndex,versionMetadata:fixed.versionMetadata},...fixed.additionalLanguageInputs];
  const chineseHash=itemDataIdentity(chinese).sha256;
  const variant=candidates.find(v=>v.chinese.sha256===chineseHash);
  if (!variant) throw new Error('中文语言文件不是已验证的 Minecraft 1.21.1 资源。');
  checkBytes(chinese,variant.chinese,'中文语言资源');
  if (args['--index']) {
    const index=JSON.parse(verifyItemDataFile(args['--index'],variant.assetIndex).toString('utf8'));
    const row=index.objects[variant.chinese.assetKey];
    assert.equal(row?.hash,variant.chinese.sha1); assert.equal(row?.size,variant.chinese.bytes);
  }
  if (args['--version']) {
    const versionBytes=boundedInput(args['--version'],2*1024*1024);
    const version=JSON.parse(versionBytes.toString('utf8'));
    // 原版元数据可按登记字节验证；启动器封装只核其游戏段引用的已验证客户端和索引。
    if (version.id==='1.21.1' && variant.versionMetadata) checkBytes(versionBytes,variant.versionMetadata,'官方版本元数据');
    const game=version.id==='1.21.1'?version:version.patches?.find((/** @type {any} */ x)=>x.id==='game'&&x.version==='1.21.1');
    if (!game || game.downloads?.client?.sha1!==fixed.client.sha1 || game.downloads.client.size!==fixed.client.bytes ||
        game.assetIndex?.id!=='17' || game.assetIndex.sha1!==variant.assetIndex.sha1 || game.assetIndex.size!==variant.assetIndex.bytes) {
      throw new Error('版本元数据中 1.21.1 客户端与所选语言资源索引不匹配。');
    }
  }
  let english;
  if (client) english=readViewerArchive(client).read(fixed.english.jarEntry,fixed.english.bytes);
  else if (args['--english']) english=verifyItemDataFile(args['--english'],fixed.english);
  else throw new Error('请提供固定客户端或其 en_us.json。');
  checkBytes(english,fixed.english,'英文语言资源');
  checkBytes(prototypes,fixed.prototypes,'名称表的本地原型输入');
  const output=itemNamesSnapshot(JSON.parse(prototypes.toString('utf8')),JSON.parse(english.toString('utf8')),JSON.parse(chinese.toString('utf8')));
  return checkBytes(output,fixed.output,'中英文物品名称表');
}

/** 各次生成具有同一组固定摘要。先在同卷准备全部文件，再逐个原子替换；加载端只缓存完整且匹配的数据。
 * @param {Record<string,Buffer>} files @param {string} [output] */
export function publishLocalItemData(files,output) {
  const directory=output??localItemRulesPath;
  if (output) mkdirSync(output);
  else for(const name of ['var','var/item-rules','var/item-rules/1.21.1']) {
    const step=resolve(projectRoot,name);
    try { mkdirSync(step); } catch(error) { if(!(error instanceof Error && 'code' in error && error.code==='EEXIST')) throw error; }
    const stat=lstatSync(step);
    if(!stat.isDirectory()||stat.isSymbolicLink()) throw new Error('本地规则目录不是普通目录。');
  }
  const real=realpathSync(directory), stage=mkdtempSync(join(real,'.generating-'));
  try {
    for(const [name,bytes] of Object.entries(files)) {
      if (basename(name)!==name || !name.endsWith('.json')) throw new Error('生成表文件名无效。');
      const final=join(real,name);
      if (existsSync(final) && !lstatSync(final).isFile()) throw new Error('生成目标不是普通文件。');
      writeFileSync(join(stage,name),bytes,{flag:'wx'});
    }
    for(const name of Object.keys(files)) renameSync(join(stage,name),join(real,name));
  } finally {
    if(realpathSync(stage)!==stage || dirname(stage)!==real || !basename(stage).startsWith('.generating-')) throw new Error('生成暂存目录已改变。');
    rmSync(stage,{recursive:true,force:false,maxRetries:3,retryDelay:100});
  }
}

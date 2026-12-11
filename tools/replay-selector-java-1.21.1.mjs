import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes:number,sha256:string}} Digest */
/** @typedef {{bytes:number|null,sha256:string|null}} PendingDigest */
/** @typedef {Digest & {path:string}} FileIdentity */
/** @typedef {Digest & {name:string}} LibraryIdentity */
/** @typedef {{name:string,raw:string,cursor:number,allowSelectors?:boolean,[key:string]:unknown}} InputRow */
/** @typedef {{name:string,raw:string,rawUnits:number[],initialCursor:number,cursor:number,remaining:string|null,remainingUnits:number[]|null,consumed:string|null,allowSelectors:boolean,status:string,[key:string]:unknown}} ResultRow */
/** @typedef {{javaVersion:string,javaRuntimeVersion:string,javaVmName:string,javaVendor:string,coreClasses:{resource:string,major:number,bytes:number,sha256:string}[],[key:string]:unknown}} RuntimeIdentity */
/** @typedef {{registrationOrder:string[],iterationOrder:string[],mapClass:string,[key:string]:unknown}} OptionRegistry */
/** @typedef {{registryClass:string,registryKey:unknown,defaultKey:string,count:number,entries:{id:number,key:string}[],keySetOrder:string[]}} EntityTypeRegistry */
/** @typedef {{caseCount:number,statuses:Record<string,number>,serverStarted:boolean,[key:string]:unknown}} Scope */
/** @typedef {{minecraftVersion:string,brigadierVersion:string,runtime:RuntimeIdentity,client:Digest,mappings:Digest,libraries:LibraryIdentity[],notices:FileIdentity[],artifacts:FileIdentity[],optionRegistry:OptionRegistry,entityTypeRegistry:EntityTypeRegistry,scope:Scope}} Sources */

// 固定摘要与来源清单分别核验。
/** @type {{probe:PendingDigest,inputs:PendingDigest,results:PendingDigest,sources:PendingDigest}} */
const frozenDigestParameters=Object.freeze({
  probe:Object.freeze({"bytes":24513,"sha256":"09ea431518cc74d67d0f9ded6befdcf5e6891f955c7e353db23d6de0370829c5"}),
  inputs:Object.freeze({"bytes":42907,"sha256":"7ad7a710c1e390285c19e7e04c754c4c9a33dae06857b7d53c139f3617696c3d"}),
  results:Object.freeze({"bytes":1567610,"sha256":"7deb1e7496f1d2e0e789fd146a6ff89bda7389673a220fd61ee7aa4aaa2acdd1"}),
  sources:Object.freeze({"bytes":41392,"sha256":"04be18614964841eaf35dac9d546aad663fc55b3a1cbe7d6bbf93cc61db29254"}),
});
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stem='selector-java-1.21.1';
const reference=path.join(root,'research/protocol/reference');
const probeRelativePath='research/protocol/probes/SelectorProbe.java';
const className='craftbody.research.SelectorProbe';
const registrationOrder=Object.freeze([
  'name','distance','level','x','y','z','dx','dy','dz','x_rotation','y_rotation',
  'limit','sort','gamemode','team','type','tag','nbt','scores','advancements','predicate',
]);
const noticePaths=Object.freeze([
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/client-mappings-header.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/dfu-upstream-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/gson-2.10.1-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-NOTICE.txt',
]);
const optionKeys=Object.freeze(['--client','--mappings','--libraries','--java','--javac']);
/** @type {Map<string,string>} */const options=new Map();
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i],value=process.argv[i+1];
  assert.ok(optionKeys.includes(key),'未知参考复跑参数：'+key);
  assert.ok(value&&!options.has(key),'参考复跑参数缺失或重复：'+key);
  options.set(key,path.resolve(value));
}
for(const key of optionKeys)assert.ok(options.has(key),'缺少参考复跑参数：'+key);
/** @param {string} key */
function option(key){
  const value=options.get(key);assert.ok(value,'缺少参考复跑参数：'+key);return value;
}
/** @param {string} label @param {PendingDigest} value @returns {Digest} */
function fixedDigest(label,value){
  const {bytes,sha256}=value;
  assert.ok(typeof bytes==='number'&&Number.isSafeInteger(bytes)&&bytes>0,'固定字节数未签发：'+label);
  assert.ok(typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256),'固定摘要未签发：'+label);
  return Object.freeze({bytes,sha256});
}
const fixedArtifacts=Object.freeze([
  Object.freeze({path:probeRelativePath,...fixedDigest('probe',frozenDigestParameters.probe)}),
  Object.freeze({path:'research/protocol/reference/'+stem+'-inputs.json',...fixedDigest('inputs',frozenDigestParameters.inputs)}),
  Object.freeze({path:'research/protocol/reference/'+stem+'-results.jsonl',...fixedDigest('results',frozenDigestParameters.results)}),
  Object.freeze({path:'research/protocol/reference/'+stem+'-sources.json',...fixedDigest('sources',frozenDigestParameters.sources)}),
]);
/** @param {string} file @param {Digest} expected */
function verify(file,expected){
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.length,expected.bytes,'来源字节数不一致：'+file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'来源摘要不一致：'+file);
}
/** @param {Uint8Array} bytes */
function decodeUtf8(bytes){return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
/** @param {string} relative */
function artifactPath(relative){
  assert.ok(!path.isAbsolute(relative),'归档路径必须相对项目根：'+relative);
  const resolved=path.resolve(root,relative),part=path.relative(root,resolved);
  assert.ok(part!==''&&!part.startsWith('..'+path.sep)&&part!=='..'&&!path.isAbsolute(part),'归档路径超出项目根：'+relative);
  return resolved;
}
for(const artifact of fixedArtifacts)verify(artifactPath(artifact.path),artifact);
const sources=/** @type {Sources} */(JSON.parse(decodeUtf8(fs.readFileSync(path.join(reference,stem+'-sources.json')))));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.brigadierVersion,'1.3.10');
assert.equal(sources.client.bytes,26836906);
assert.equal(sources.client.sha256,'499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99');
assert.equal(sources.mappings.bytes,9598610);
assert.equal(sources.mappings.sha256,'140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec');
assert.equal(sources.runtime.javaVersion,'21.0.12.1');
assert.equal(sources.runtime.javaRuntimeVersion,'21.0.12.1+1-LTS');
assert.equal(sources.runtime.javaVmName,'OpenJDK 64-Bit Server VM');
assert.equal(sources.runtime.javaVendor,'Eclipse Adoptium');
assert.equal(sources.runtime.coreClasses.length,47);
assert.ok(sources.runtime.coreClasses.every(entry=>entry.major===65));
assert.equal(new Set(sources.runtime.coreClasses.map(entry=>entry.resource)).size,sources.runtime.coreClasses.length);
assert.deepEqual(sources.optionRegistry.registrationOrder,registrationOrder);
assert.equal(sources.optionRegistry.mapClass,'java.util.HashMap');
assert.deepEqual([...sources.optionRegistry.iterationOrder].sort(),[...registrationOrder].sort());
assert.equal(sources.entityTypeRegistry.count,130);
assert.equal(sources.entityTypeRegistry.entries.length,130);
assert.equal(new Set(sources.entityTypeRegistry.entries.map(entry=>entry.key)).size,130);
assert.deepEqual(sources.entityTypeRegistry.entries.map(entry=>entry.id),Array.from({length:130},(_,index)=>index));
assert.deepEqual(sources.entityTypeRegistry.entries.map(entry=>entry.key).sort(),[...sources.entityTypeRegistry.keySetOrder].sort());
assert.equal(sources.entityTypeRegistry.entries[128].key,'minecraft:player');
assert.equal(sources.entityTypeRegistry.entries[129].key,'minecraft:fishing_bobber');
assert.equal(sources.entityTypeRegistry.defaultKey,'minecraft:pig');
assert.equal(sources.scope.serverStarted,false);
assert.ok(Number.isSafeInteger(sources.scope.caseCount)&&sources.scope.caseCount>0);
assert.equal(sources.notices.length,5);
assert.deepEqual(sources.notices.map(notice=>notice.path).sort(),[...noticePaths].sort());
assert.ok(Array.isArray(sources.libraries)&&sources.libraries.length>0);
assert.equal(new Set(sources.libraries.map(library=>library.name)).size,sources.libraries.length);
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
for(const library of sources.libraries){
  assert.ok(path.basename(library.name)===library.name&&/\.jar$/.test(library.name),'依赖名称必须为单个 JAR 文件：'+library.name);
  verify(path.join(option('--libraries'),library.name),library);
}
for(const notice of sources.notices)verify(artifactPath(notice.path),notice);
for(const artifact of sources.artifacts)verify(artifactPath(artifact.path),artifact);
for(const fixed of fixedArtifacts.slice(0,3)){
  const declared=sources.artifacts.filter(artifact=>artifact.path===fixed.path);
  assert.equal(declared.length,1,'来源清单需要唯一归档身份：'+fixed.path);
  assert.equal(declared[0].bytes,fixed.bytes);assert.equal(declared[0].sha256,fixed.sha256);
}
const rows=/** @type {InputRow[]} */(JSON.parse(decodeUtf8(fs.readFileSync(path.join(reference,stem+'-inputs.json')))));
assert.ok(Array.isArray(rows));assert.equal(rows.length,sources.scope.caseCount);
assert.equal(new Set(rows.map(row=>row.name)).size,rows.length);
assert.ok(rows.every(row=>typeof row.name==='string'&&row.name!==''&&typeof row.raw==='string'
  &&Number.isSafeInteger(row.cursor)&&row.cursor>=0&&row.cursor<=row.raw.length
  &&(row.allowSelectors===undefined||typeof row.allowSelectors==='boolean')));
const expectedBytes=fs.readFileSync(path.join(reference,stem+'-results.jsonl'));
/** @param {Uint8Array} bytes @returns {ResultRow[]} */
function jsonLines(bytes){
  const text=decodeUtf8(bytes);
  assert.ok(text.endsWith('\n')&&!text.includes('\r'),'参考 JSONL 必须使用 LF 并保留最终换行');
  const lines=text.slice(0,-1).split('\n');assert.ok(lines.every(line=>line!==''),'参考 JSONL 不接受空行');
  return lines.map(line=>/** @type {ResultRow} */(JSON.parse(line)));
}
const expected=jsonLines(expectedBytes);assert.equal(expected.length,rows.length);
assert.ok(rows.every((row,index)=>row.name===expected[index].name&&row.raw===expected[index].raw
  &&row.cursor===expected[index].initialCursor&&(row.allowSelectors??true)===expected[index].allowSelectors));
const cwd=path.join(tmpdir(), 'craftbody-reference/selector-java-1.21.1-replay');
fs.mkdirSync(cwd,{recursive:true});
const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const classpath=[classes,option('--client'),...sources.libraries.map(library=>path.join(option('--libraries'),library.name))].join(path.delimiter);
const processEnvironment={...process.env};
for(const key of ['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'])delete processEnvironment[key];
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} stderrName @returns {Buffer} */
function run(command,args,input,stderrName){
  const result=spawnSync(command,args,{cwd,env:processEnvironment,input,maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']});
  fs.writeFileSync(path.join(cwd,stderrName),result.stderr??Buffer.alloc(0));
  if(result.error)throw result.error;
  assert.equal(result.status,0,'参考进程失败：'+command+'\n'+decodeUtf8(result.stderr??Buffer.alloc(0)));
  return Buffer.from(decodeUtf8(result.stdout??Buffer.alloc(0)).replace(/\r\n/g,'\n'),'utf8');
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',classpath,'-d',classes,artifactPath(probeRelativePath)],undefined,'compile.stderr.txt');
const identity=/** @type {RuntimeIdentity} */(JSON.parse(decodeUtf8(run(option('--java'),['-cp',classpath,className,'--identity'],undefined,'identity.stderr.txt'))));
assert.deepEqual(identity,sources.runtime,'Java 运行时身份存在差异');
const optionRegistry=/** @type {OptionRegistry} */(JSON.parse(decodeUtf8(run(option('--java'),['-cp',classpath,className,'--registry'],undefined,'registry.stderr.txt'))));
assert.deepEqual(optionRegistry,sources.optionRegistry,'官方选项注册元数据存在差异');
const entityTypeRegistry=/** @type {EntityTypeRegistry} */(JSON.parse(decodeUtf8(run(option('--java'),['-cp',classpath,className,'--entity-registry'],undefined,'entity-registry.stderr.txt'))));
assert.deepEqual(entityTypeRegistry,sources.entityTypeRegistry,'官方实体类型目录存在差异');
const actualBytes=run(option('--java'),['-cp',classpath,className],rows.map(row=>JSON.stringify(row)).join('\n')+'\n','probe.stderr.txt');
const actual=jsonLines(actualBytes);assert.equal(actual.length,rows.length);
for(let i=0;i<actual.length;i++)assert.deepEqual(actual[i],expected[i],'官方参考差异：'+rows[i].name);
assert.ok(actualBytes.equals(expectedBytes),'官方参考序列化字节存在差异');
/** @param {string} text */
function units(text){return Array.from({length:text.length},(_,index)=>text.charCodeAt(index));}
/** @type {Record<string,number>} */const statuses={};
for(let i=0;i<actual.length;i++){
  const row=actual[i],input=rows[i];
  assert.equal(row.name,input.name);assert.equal(row.raw,input.raw);
  assert.equal(row.initialCursor,input.cursor);assert.equal(row.allowSelectors,input.allowSelectors??true);
  assert.deepEqual(row.rawUnits,units(row.raw));assert.ok(Number.isSafeInteger(row.cursor));
  assert.ok(['success','syntaxError','hardException'].includes(row.status));
  if(row.cursor>=0&&row.cursor<=row.raw.length){
    assert.ok(row.cursor>=row.initialCursor);
    assert.equal(row.consumed,row.raw.slice(row.initialCursor,row.cursor));
    assert.equal(row.remaining,row.raw.slice(row.cursor));
    assert.deepEqual(row.remainingUnits,units(row.raw.slice(row.cursor)));
  }else{
    assert.equal(row.consumed,null);assert.equal(row.remaining,null);assert.equal(row.remainingUnits,null);
  }
  statuses[row.status]=(statuses[row.status]??0)+1;
}
assert.deepEqual(statuses,sources.scope.statuses);
const report={
  minecraftVersion:sources.minecraftVersion,brigadierVersion:sources.brigadierVersion,
  caseCount:rows.length,matched:actual.length,coreClasses:identity.coreClasses.length,
  optionCount:optionRegistry.registrationOrder.length,entityTypeCount:entityTypeRegistry.count,statuses,byteMatched:true,
  serverStarted:false,
};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
fs.writeFileSync(path.join(cwd,'identity.json'),JSON.stringify(identity,null,2)+'\n','utf8');
fs.writeFileSync(path.join(cwd,'option-registry.json'),JSON.stringify(optionRegistry,null,2)+'\n','utf8');
fs.writeFileSync(path.join(cwd,'entity-type-registry.json'),JSON.stringify(entityTypeRegistry,null,2)+'\n','utf8');
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n','utf8');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

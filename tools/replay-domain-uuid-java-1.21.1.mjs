import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes:number,sha256:string,sha1?:string}} Digest */
/** @typedef {Digest & {path:string}} Artifact */
/** @typedef {Digest & {name:string}} Library */
/** @typedef {{resource:string,major:number,bytes:number,sha256:string}} ClassIdentity */
/** @typedef {{javaVersion:string,javaRuntimeVersion:string,javaVendor:string,javaVmName:string,uuidCodec:string,nbtOps:string,coreClasses:ClassIdentity[],dfuClasses:ClassIdentity[],minecraftClasses:ClassIdentity[],gsonClasses:ClassIdentity[]}} Runtime */
/** @typedef {{minecraftVersion:string,dataFixerUpperVersion:string,runtime:Runtime,client:Digest,mappings:Digest,libraries:Library[],notices:Artifact[],artifacts:Artifact[],scope:{caseCount:number,statuses:Record<string,number>,byMode:Record<string,number>,hardExceptionPhases:Record<string,number>,partialCases:number,serverStarted:boolean,styleDecoded:boolean,componentDecoded:boolean,encodingObserved:boolean}}} Sources */
/** @typedef {{name:string,mode:string,raw?:string,hex?:string,items?:unknown[],first?:string,second?:string}} Input */
/** @typedef {{name:string,status:string,phase?:string,hasPartial?:boolean,[key:string]:unknown}} Result */

const frozenDigests=Object.freeze({
  "probe": {
    "bytes": 9736,
    "sha256": "943fc0df37179fdc075b3edb7693819f38438ac1420604843266c631db5e1925"
  },
  "inputs": {
    "bytes": 34259,
    "sha256": "a0f99e6de0574a8672ea0eb24bb3e2961106385566002ccb023aee9327becb5c"
  },
  "results": {
    "bytes": 75039,
    "sha256": "815da5c207fe16dad5eb6530fd730cc9abd676ab5ddd0ec4a5fd3673cf00756a"
  },
  "sources": {
    "bytes": 27173,
    "sha256": "a3542afcf2140b222b55d0d0c464749a46c3f948cf2c569a4d026b0861663d8e"
  }
});
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stem='domain-uuid-java-1.21.1',base='research/protocol/reference/'+stem;
const probe='research/protocol/probes/DomainUuidProbe.java',className='craftbody.research.DomainUuidProbe';
const flags=['--client','--mappings','--libraries','--java','--javac'];
/** @type {Map<string,string>} */const options=new Map();
for(let index=2;index<process.argv.length;index+=2) {
  const key=process.argv[index],value=process.argv[index+1];
  assert.ok(flags.includes(key)&&value&&!options.has(key),'复跑参数未知、缺失或重复：'+key);
  options.set(key,path.resolve(value));
}
for(const key of flags)assert.ok(options.has(key),'缺少复跑参数：'+key);
/** @param {string} key */function option(key) {const value=options.get(key);assert.ok(value);return value;}
/** @param {string} relative */
function artifactPath(relative) {
  assert.ok(!path.isAbsolute(relative));const absolute=path.resolve(root,relative),local=path.relative(root,absolute);
  assert.ok(local!==''&&local!=='..'&&!local.startsWith('..'+path.sep)&&!path.isAbsolute(local));
  return absolute;
}
/** @param {Uint8Array} bytes */
function decode(bytes) {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
/** @param {string} file @param {Digest} expected */
function verify(file,expected) {
  assert.ok(Number.isSafeInteger(expected.bytes)&&expected.bytes>0);assert.match(expected.sha256,/^[a-f0-9]{64}$/);
  const bytes=fs.readFileSync(file);assert.equal(bytes.length,expected.bytes,file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,file);
  if(expected.sha1!==undefined)assert.equal(createHash('sha1').update(bytes).digest('hex'),expected.sha1,file);
}
const fixed=[
  {path:probe,...frozenDigests.probe},
  {path:base+'-inputs.json',...frozenDigests.inputs},
  {path:base+'-results.jsonl',...frozenDigests.results},
  {path:base+'-sources.json',...frozenDigests.sources},
];
for(const file of fixed) {
  const absolute=artifactPath(file.path);verify(absolute,file);
  const text=decode(fs.readFileSync(absolute));assert.ok(text.endsWith('\n')&&!text.includes('\r'),'固定文件需要UTF-8/LF');
}
const sources=/** @type {Sources} */(JSON.parse(decode(fs.readFileSync(artifactPath(base+'-sources.json')))));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.dataFixerUpperVersion,'8.0.16');
assert.equal(sources.client.sha256,'499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99');
assert.equal(sources.client.bytes,26836906);
assert.equal(sources.mappings.sha256,'140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec');
assert.equal(sources.mappings.bytes,9598610);
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
assert.equal(sources.libraries.length,30);assert.equal(new Set(sources.libraries.map(row=>row.name)).size,30);
for(const library of sources.libraries) {
  assert.ok(path.basename(library.name)===library.name&&library.name.endsWith('.jar'));
  verify(path.join(option('--libraries'),library.name),library);
}
const notices=[
  'client-mappings-header.txt','dfu-upstream-LICENSE.txt','gson-2.10.1-LICENSE.txt',
  'commons-lang3-3.14.0-LICENSE.txt','commons-lang3-3.14.0-NOTICE.txt',
].map(name=>'research/protocol/license-notices/sources/java-item-recursive-1.21.1/'+name);
assert.deepEqual(sources.notices.map(row=>row.path).sort(),notices.sort());
for(const file of sources.notices)verify(artifactPath(file.path),file);
assert.equal(sources.artifacts.length,3);
for(const file of fixed.slice(0,3)) {
  const match=sources.artifacts.filter(row=>row.path===file.path);assert.equal(match.length,1);
  assert.equal(match[0].bytes,file.bytes);assert.equal(match[0].sha256,file.sha256);
}
for(const file of sources.artifacts)verify(artifactPath(file.path),file);
const runtime=sources.runtime;
assert.equal(runtime.javaVersion,'21.0.12.1');assert.equal(runtime.javaRuntimeVersion,'21.0.12.1+1-LTS');
assert.equal(runtime.javaVendor,'Eclipse Adoptium');assert.equal(runtime.javaVmName,'OpenJDK 64-Bit Server VM');
assert.equal(runtime.uuidCodec,'com.mojang.serialization.Codec$2');assert.equal(runtime.nbtOps,'up');
for(const [classes,count,major] of /** @type {[ClassIdentity[],number,number][]} */([
  [runtime.coreClasses,21,65],[runtime.dfuClasses,12,61],[runtime.minecraftClasses,19,65],[runtime.gsonClasses,2,51],
])) {
  assert.equal(classes.length,count);assert.equal(new Set(classes.map(row=>row.resource)).size,count);
  assert.ok(classes.every(row=>row.major===major));
}
const expectedClasses=[...runtime.coreClasses,...runtime.dfuClasses,...runtime.minecraftClasses,...runtime.gsonClasses];
assert.equal(new Set(expectedClasses.map(row=>row.resource)).size,54);
assert.equal(sources.scope.caseCount,271);
for(const flag of ['serverStarted','styleDecoded','componentDecoded','encodingObserved'])assert.equal(/** @type {any} */(sources.scope)[flag],false);
const inputs=/** @type {Input[]} */(JSON.parse(decode(fs.readFileSync(artifactPath(base+'-inputs.json')))));
assert.equal(inputs.length,271);assert.equal(new Set(inputs.map(row=>row.name)).size,271);
const byMode={json:156,tracked:18,snbt:48,converted:4,wire:29,alternative:16};
for(const row of inputs) {
  assert.ok(row&&typeof row==='object'&&!Array.isArray(row)&&typeof row.name==='string'&&row.name!=='');
  assert.ok(Object.keys(row).every(key=>['name','mode','raw','hex','items','first','second'].includes(key)));
  assert.ok(Object.hasOwn(byMode,row.mode));
  if(['json','snbt','converted'].includes(row.mode))assert.equal(typeof row.raw,'string');
  if(row.mode==='wire')assert.ok(typeof row.hex==='string'&&/^(?:[0-9a-f]{2})+$/.test(row.hex));
  if(row.mode==='tracked')assert.ok(Array.isArray(row.items));
  if(row.mode==='alternative')assert.ok(['success','error','partial','hard'].includes(row.first??'')&&['success','error','partial','hard'].includes(row.second??''));
}
assert.deepEqual(Object.fromEntries(Object.keys(byMode).map(mode=>[mode,inputs.filter(row=>row.mode===mode).length])),byMode);
assert.deepEqual(sources.scope.byMode,byMode);
/** @param {Uint8Array} bytes @returns {Result[]} */
function lines(bytes) {
  const text=decode(bytes);assert.ok(text.endsWith('\n')&&!text.includes('\r'));
  return text.slice(0,-1).split('\n').map(row=>{assert.ok(row!=='');return /** @type {Result} */(JSON.parse(row));});
}
const expectedBytes=fs.readFileSync(artifactPath(base+'-results.jsonl')),expected=lines(expectedBytes);
assert.equal(expected.length,inputs.length);expected.forEach((row,index)=>assert.equal(row.name,inputs[index].name));
const cwd=path.join(tmpdir(), 'craftbody-reference/domain-uuid-java-1.21.1-replay');fs.mkdirSync(cwd,{recursive:true});
const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const libraries=sources.libraries.map(row=>path.join(option('--libraries'),row.name));
const classpath=[classes,option('--client'),...libraries].join(path.delimiter);
const env={...process.env};
for(const key of Object.keys(env))if(['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(key.toUpperCase()))delete env[key];
/** @param {string} binary @param {string[]} args @param {string} name @param {string} [input] */
function execute(binary,args,name,input) {
  const run=spawnSync(binary,args,{cwd,env,input:input===undefined?undefined:Buffer.from(input),maxBuffer:64*1024*1024,timeout:120000});
  fs.writeFileSync(path.join(cwd,name+'-stderr.txt'),run.stderr??Buffer.alloc(0));
  assert.ifError(run.error);assert.equal(run.signal,null);assert.equal(run.status,0,name);
  const bytes=run.stdout??Buffer.alloc(0);fs.writeFileSync(path.join(cwd,name+'-stdout.txt'),bytes);return bytes;
}
execute(option('--javac'),['--release','17','-encoding','UTF-8','-cp',libraries.join(path.delimiter),'-d',classes,artifactPath(probe)],'compile');
const compiled=fs.readFileSync(path.join(classes,'craftbody/research/DomainUuidProbe.class'));
assert.equal(compiled.readUInt16BE(6),61);
const actualIdentity=JSON.parse(decode(execute(option('--java'),['-cp',classpath,className,'--identity'],'identity')));
assert.deepEqual(actualIdentity,runtime);
const stdout=execute(option('--java'),['-cp',classpath,className],'cases',inputs.map(row=>JSON.stringify(row)).join('\n')+'\n');
const actualBytes=Buffer.from(decode(stdout).replace(/\r\n/g,'\n'));
const actual=lines(actualBytes);assert.deepEqual(actual,expected);assert.deepEqual(actualBytes,expectedBytes);
const statuses=Object.fromEntries(['dataError','success','hardException'].map(status=>[status,actual.filter(row=>row.status===status).length]));
const phases=Object.fromEntries(['decode','input'].map(phase=>[phase,actual.filter(row=>row.status==='hardException'&&row.phase===phase).length]));
assert.deepEqual(statuses,{dataError:178,success:59,hardException:34});assert.deepEqual(statuses,sources.scope.statuses);
assert.deepEqual(phases,{decode:27,input:7});assert.deepEqual(phases,sources.scope.hardExceptionPhases);
assert.equal(actual.filter(row=>row.hasPartial===true).length,43);assert.equal(sources.scope.partialCases,43);
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
const report={caseCount:271,statuses,byMode,phases,partialCases:43,identity:'54 class resources match',jsonlBytes:'match'};
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');
process.stdout.write(JSON.stringify(report)+'\n');

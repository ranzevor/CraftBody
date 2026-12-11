import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes:number,sha256:string}} Digest */
/** @typedef {Digest & {path:string}} Artifact */
/** @typedef {{name:string,mode:string,raw:string,start:number,wrap:boolean}} Input */
/** @typedef {{name:string,mode:string,raw:string,rawUnits:number[],start:number,wrap:boolean,status:string,reason?:string,cursor:number,consumed:string,remaining:string}} Result */
/** @typedef {{coreClasses:{resource:string,major:number,bytes:number,sha256:string}[],[key:string]:unknown}} Runtime */
/** @typedef {{minecraftVersion:string,brigadierVersion:string,runtime:Runtime,client:Digest,mappings:Digest,libraries:(Digest & {name:string})[],notices:Artifact[],artifacts:Artifact[],scope:{caseCount:number,modes:Record<string,number>,statuses:Record<string,number>,reasons:Record<string,number>,nonzeroStarts:number,wrappedRotation:number,fullConsumption:boolean,trim:boolean,serverStarted:boolean,rangeMatchingExecuted:boolean}}} Sources */
const fixed=Object.freeze([
  {path:'research/protocol/probes/ExpressionRangesProbe.java',bytes:8096,sha256:'aee9cd95e63751d1d2a5a10f37739222eb81063223b346ff305b029fbc3b374c'},
  {path:'research/protocol/reference/expression-ranges-java-1.21.1-inputs.json',bytes:55045,sha256:'0a92984aab8a1e4d33930ae94415ced12c2eb3fdd92930c55e758ef767ff1f41'},
  {path:'research/protocol/reference/expression-ranges-java-1.21.1-results.jsonl',bytes:158443,sha256:'14a088cc26ae7071c7aa3fc452b8d8f09e14feb81054dacea9a90fdc31f11fab'},
  {path:'research/protocol/reference/expression-ranges-java-1.21.1-sources.json',bytes:18763,sha256:'a3696309d3941e86ebeef950af2bef7b322fb54ff9180b09b43dba61683f8fff'},
]);
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
/** @param {string} file @param {Digest} identity */
function verify(file,identity) {
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.length,identity.bytes,'来源字节数不一致：'+file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),identity.sha256,'来源摘要不一致：'+file);
}
for(const artifact of fixed)verify(path.join(root,artifact.path),artifact);
const stem='expression-ranges-java-1.21.1',reference=path.join(root,'research/protocol/reference');
const sources=/** @type {Sources} */(JSON.parse(fs.readFileSync(path.join(reference,stem+'-sources.json'),'utf8')));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.brigadierVersion,'1.3.10');
assert.equal(sources.scope.caseCount,420);assert.equal(sources.runtime.coreClasses.length,23);
assert.ok(sources.runtime.coreClasses.every(value=>value.major===65));assert.equal(sources.notices.length,5);
for(const field of ['fullConsumption','trim','serverStarted','rangeMatchingExecuted']) {
  assert.equal(/** @type {Record<string,unknown>} */(sources.scope)[field],false);
}
/** @type {Map<string,string>} */const options=new Map();
for(let index=2;index<process.argv.length;index+=2) {
  const name=process.argv[index],value=process.argv[index+1];
  assert.ok(['--client','--mappings','--libraries','--java','--javac'].includes(name),'未知复跑参数：'+name);
  assert.ok(value&&!options.has(name),'复跑参数缺失或重复：'+name);options.set(name,path.resolve(value));
}
/** @param {string} name */
function option(name) {const value=options.get(name);assert.ok(value,'缺少复跑参数：'+name);return value;}
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
for(const library of sources.libraries)verify(path.join(option('--libraries'),library.name),library);
for(const notice of sources.notices)verify(path.join(root,notice.path),notice);
for(const artifact of sources.artifacts)verify(path.join(root,artifact.path),artifact);
const inputs=/** @type {Input[]} */(JSON.parse(fs.readFileSync(path.join(reference,stem+'-inputs.json'),'utf8')));
const expectedText=fs.readFileSync(path.join(reference,stem+'-results.jsonl'),'utf8');
const expected=expectedText.trimEnd().split('\n').map(line=>/** @type {Result} */(JSON.parse(line)));
assert.equal(inputs.length,420);assert.equal(expected.length,inputs.length);
assert.equal(new Set(inputs.map(row=>row.name)).size,inputs.length);
for(const row of inputs) {
  assert.ok(['int','double','wrappedInt','wrappedFloat'].includes(row.mode));
  assert.equal(typeof row.raw,'string');assert.equal(typeof row.wrap,'boolean');
  assert.ok(Number.isSafeInteger(row.start)&&row.start>=0&&row.start<=row.raw.length);
  assert.ok(!row.wrap||row.mode.startsWith('wrapped'));
}
const cwd=path.join(tmpdir(), 'craftbody-reference/expression-ranges-java-1.21.1-replay'),classes=path.join(cwd,'classes');
fs.mkdirSync(classes,{recursive:true});
const classpath=[classes,option('--client'),...sources.libraries.map(value=>path.join(option('--libraries'),value.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} log */
function run(command,args,input,log) {
  const result=spawnSync(command,args,{cwd,encoding:'utf8',input,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
  fs.writeFileSync(path.join(cwd,log),result.stderr??'');
  if(result.error)throw result.error;
  assert.equal(result.status,0,'参考进程失败：'+command+'\n'+result.stderr);
  const text=result.stdout??'';assert.ok(!text.includes('\r'),'参考输出必须使用LF');return text;
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',classpath,'-d',classes,
  path.join(root,'research/protocol/probes/ExpressionRangesProbe.java')],undefined,'compile.stderr.txt');
const runtime=/** @type {Runtime} */(JSON.parse(run(option('--java'),['-cp',classpath,
  'craftbody.research.ExpressionRangesProbe','--identity'],undefined,'identity.stderr.txt')));
assert.deepEqual(runtime,sources.runtime);
const actualText=run(option('--java'),['-cp',classpath,'craftbody.research.ExpressionRangesProbe'],
  inputs.map(value=>JSON.stringify(value)).join('\n')+'\n','probe.stderr.txt');
const actual=actualText.trimEnd().split('\n').map(line=>/** @type {Result} */(JSON.parse(line)));
assert.equal(actual.length,inputs.length);
for(let index=0;index<inputs.length;index++)assert.equal(JSON.stringify(actual[index]),JSON.stringify(expected[index]),'官方差异：'+inputs[index].name);
assert.equal(actualText,expectedText,'LF字节存在差异');
/** @type {Record<string,number>} */const modes={};
/** @type {Record<string,number>} */const statuses={};
/** @type {Record<string,number>} */const reasons={};
let nonzeroStarts=0,wrappedRotation=0;
for(let index=0;index<actual.length;index++) {
  const row=actual[index],input=inputs[index];
  assert.equal(row.raw,input.raw);assert.equal(row.start,input.start);assert.equal(row.mode,input.mode);
  assert.equal(row.wrap,input.wrap);assert.equal(row.consumed,input.raw.slice(row.start,row.cursor));
  assert.equal(row.remaining,input.raw.slice(row.cursor));
  assert.deepEqual(row.rawUnits,Array.from({length:row.raw.length},(_,ordinal)=>row.raw.charCodeAt(ordinal)));
  modes[row.mode]=(modes[row.mode]??0)+1;statuses[row.status]=(statuses[row.status]??0)+1;
  if(row.reason)reasons[row.reason]=(reasons[row.reason]??0)+1;
  if(row.start!==0)nonzeroStarts++;if(row.wrap)wrappedRotation++;
}
const profile={modes,statuses,reasons,nonzeroStarts,wrappedRotation};
for(const key of Object.keys(profile))assert.deepEqual(/** @type {Record<string,unknown>} */(profile)[key],
  /** @type {Record<string,unknown>} */(sources.scope)[key]);
const report={cases:actual.length,matched:actual.length,lfBytesMatched:true,coreClasses:runtime.coreClasses.length,...profile,serverStarted:false};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualText);
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

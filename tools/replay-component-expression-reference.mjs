import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes:number,sha256:string}} Digest */
/** @typedef {Digest & {path:string}} Artifact */
/** @typedef {Digest & {name:string}} Library */
/** @typedef {{id:string,mode:string,input:string,start:number}} Input */
/** @typedef {{id:string,mode:string,initialCursor:number,status:string,cursor:number,remaining?:string}} Result */
/** @typedef {{coreClasses:{resource:string,major:number,bytes:number,sha256:string}[]}} Identity */
/** @typedef {{caseCount:number,statuses:Record<string,number>,nonzeroInitialCursors:number,successWithRemaining:number,legalInitialCursorsOnly:boolean,rawStringsOnly:boolean,fullConsumption:boolean,trim:boolean,expressionCompilation:boolean,serverStarted:boolean}} Scope */
/** @typedef {{minecraftVersion:string,brigadierVersion:string,runtime:Identity,client:Digest,mappings:Digest,libraries:Library[],notices:Artifact[],artifacts:Artifact[],scope:Scope}} Sources */
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixedArtifacts=Object.freeze([
  {path:'research/protocol/probes/ComponentExpressionProbe.java',bytes:8893,sha256:'1e9c0510dfc78c55426c9fb148b3bd1279f17cac378c962fd9ae100241a631ea'},
  {path:'research/protocol/reference/component-expression-java-1.21.1-inputs.json',bytes:57154,sha256:'d85347db322ad1bc1ef812a1882b76a2871144d380d058cf2dc058074ca9665a'},
  {path:'research/protocol/reference/component-expression-java-1.21.1-results.jsonl',bytes:56377,sha256:'eb713f0e89bd95ea7883a3b580105edeafcb00d98992e47da8ff27904f137a89'},
  {path:'research/protocol/reference/component-expression-java-1.21.1-sources.json',bytes:17332,sha256:'71e465ce8554491635635351c2d0848567408a7a6ebbb62d62a4a1acbd9fd79e'},
]);
/** @param {string} file @param {Digest} expected */
function verify(file,expected) {
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.length,expected.bytes,'参考来源字节数不一致：'+file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'参考来源摘要不一致：'+file);
}
for(const artifact of fixedArtifacts)verify(path.join(root,artifact.path),artifact);
const stem=path.join(root,'research/protocol/reference/component-expression-java-1.21.1');
const sources=/** @type {Sources} */(JSON.parse(fs.readFileSync(stem+'-sources.json','utf8')));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.brigadierVersion,'1.3.10');
assert.equal(sources.runtime.coreClasses.length,19);assert.ok(sources.runtime.coreClasses.every(row=>row.major===65));
assert.equal(sources.libraries.length,30);assert.equal(sources.notices.length,5);
assert.equal(sources.scope.caseCount,246);assert.equal(sources.scope.legalInitialCursorsOnly,true);
assert.equal(sources.scope.rawStringsOnly,true);
for(const key of ['fullConsumption','trim','expressionCompilation','serverStarted']) {
  assert.equal(/** @type {Record<string,unknown>} */(sources.scope)[key],false);
}
/** @type {Map<string,string>} */const options=new Map();
for(let index=2;index<process.argv.length;index+=2) {
  const key=process.argv[index],value=process.argv[index+1];
  assert.ok(['--client','--mappings','--libraries','--java','--javac'].includes(key),'未知参考复跑参数：'+key);
  assert.ok(value&&!options.has(key),'参考复跑参数缺失或重复：'+key);options.set(key,path.resolve(value));
}
/** @param {string} key */
function option(key) {const value=options.get(key);assert.ok(value,'缺少参考复跑参数：'+key);return value;}
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
for(const library of sources.libraries)verify(path.join(option('--libraries'),library.name),library);
for(const notice of sources.notices)verify(path.join(root,notice.path),notice);
for(const artifact of sources.artifacts)verify(path.join(root,artifact.path),artifact);
const inputs=/** @type {Input[]} */(JSON.parse(fs.readFileSync(stem+'-inputs.json','utf8')));
const expectedText=fs.readFileSync(stem+'-results.jsonl','utf8');
const expected=expectedText.trimEnd().split('\n').map(line=>/** @type {Result} */(JSON.parse(line)));
assert.equal(inputs.length,246);assert.equal(expected.length,inputs.length);
assert.equal(new Set(inputs.map(row=>row.id)).size,inputs.length);
assert.ok(inputs.every((row,index)=>row.id===expected[index].id&&row.mode===expected[index].mode&&row.start===expected[index].initialCursor));
assert.ok(inputs.every(row=>typeof row.input==='string'&&Number.isInteger(row.start)&&row.start>=0&&row.start<=row.input.length));
const cwd=path.join(tmpdir(), 'craftbody-reference/component-expression-reference-replay'),classes=path.join(cwd,'classes');
fs.mkdirSync(classes,{recursive:true});
const classpath=[classes,option('--client'),...sources.libraries.map(library=>path.join(option('--libraries'),library.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} stderrName */
function run(command,args,input,stderrName) {
  const result=spawnSync(command,args,{cwd,encoding:'utf8',input,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
  fs.writeFileSync(path.join(cwd,stderrName),result.stderr??'','utf8');
  if(result.error)throw result.error;
  assert.equal(result.status,0,'参考进程失败：'+command+'\n'+result.stderr);
  return (result.stdout??'').replace(/\r\n/g,'\n');
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',classpath,'-d',classes,path.join(root,fixedArtifacts[0].path)],undefined,'compile.stderr.txt');
const identity=/** @type {Identity} */(JSON.parse(run(option('--java'),['-cp',classpath,'craftbody.research.ComponentExpressionProbe','--identity'],undefined,'identity.stderr.txt')));
assert.deepEqual(identity,sources.runtime);
const actualText=run(option('--java'),['-cp',classpath,'craftbody.research.ComponentExpressionProbe'],inputs.map(row=>JSON.stringify(row)).join('\n')+'\n','probe.stderr.txt');
const actual=actualText.trimEnd().split('\n').map(line=>/** @type {Result} */(JSON.parse(line)));
assert.equal(actual.length,inputs.length);
for(let index=0;index<actual.length;index++)assert.deepEqual(actual[index],expected[index],'官方参考差异：'+inputs[index].id);
assert.equal(actualText,expectedText,'官方参考LF字节存在差异');
/** @type {Record<string,number>} */const statuses={};
for(const row of actual)statuses[row.status]=(statuses[row.status]??0)+1;
const nonzeroInitialCursors=inputs.filter(row=>row.start!==0).length;
const successWithRemaining=actual.filter(row=>row.status==='success'&&row.remaining&&row.remaining!=='').length;
assert.deepEqual(statuses,sources.scope.statuses);
assert.equal(nonzeroInitialCursors,sources.scope.nonzeroInitialCursors);
assert.equal(successWithRemaining,sources.scope.successWithRemaining);
const report={minecraftVersion:sources.minecraftVersion,brigadierVersion:sources.brigadierVersion,caseCount:inputs.length,matched:actual.length,coreClasses:identity.coreClasses.length,statuses,nonzeroInitialCursors,successWithRemaining,serverStarted:false};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualText,'utf8');
fs.writeFileSync(path.join(cwd,'identity.json'),JSON.stringify(identity,null,2)+'\n','utf8');
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n','utf8');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

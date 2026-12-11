import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** @typedef {{bytes:number,sha256:string}} Digest */
/** @typedef {Digest & {path:string}} FileIdentity */
/** @typedef {Digest & {name:string}} LibraryIdentity */
/** @typedef {{name:string,raw:string,cursor:number}} InputRow */
/** @typedef {{root:number,tagCount:number,maxContainerDepth:number,tags:{id:number}[]}} Pattern */
/** @typedef {{kind:string,originalPosition:number,firstIdentityIndex:number,pattern?:Pattern}} Node */
/** @typedef {{original:string,nodeCount:number,positionMapSize:number,estimatedPathDepth:number,nodes:Node[]}} Compiled */
/** @typedef {{name:string,raw:string,rawUnits:number[],initialCursor:number,cursor:number,remaining:string,remainingUnits:number[],status:string,phase?:string,compiled?:Compiled}} ResultRow */
/** @typedef {{coreClasses:{resource:string,major:number,bytes:number,sha256:string}[],[key:string]:unknown}} RuntimeIdentity */
/** @typedef {{caseCount:number,statuses:Record<string,number>,hardExceptionPhases:Record<string,number>,nodeKinds:Record<string,number>,zeroNodeCases:number,nonzeroInitialCursors:number,successWithRemaining:number,aliasCases:number,maximumNodes:number,maximumMatcherContainerDepth:number,flatLongPathCases:number,matcherDepthCases:number,legalInitialCursorsOnly:boolean,rawStringsOnly:boolean,fullConsumption:boolean,trim:boolean,tagQuery:boolean,tagMutation:boolean,serverStarted:boolean}} Scope */
/** @typedef {{minecraftVersion:string,brigadierVersion:string,runtime:RuntimeIdentity,client:Digest,mappings:Digest,libraries:LibraryIdentity[],notices:FileIdentity[],artifacts:FileIdentity[],scope:Scope}} Sources */

const fixedArtifacts=Object.freeze([
  {
    "path": "research/protocol/probes/NbtPathProbe.java",
    "bytes": 12792,
    "sha256": "e891e1c710179775cb53cfece2be8a97e3a64779101a1b45f444415ba62faad0"
  },
  {
    "path": "research/protocol/reference/nbt-path-java-1.21.1-inputs.json",
    "bytes": 35947,
    "sha256": "8f51fbce36e2dccf20278cfbf4a85f1c243389fae93104e1952bf0a24fc32ab6"
  },
  {
    "path": "research/protocol/reference/nbt-path-java-1.21.1-results.jsonl",
    "bytes": 1111039,
    "sha256": "1a143043619e0f43613c5c16c491fc66e4bfac5bbaf2aaf1d071494ccbfa4628"
  },
  {
    "path": "research/protocol/reference/nbt-path-java-1.21.1-sources.json",
    "bytes": 22004,
    "sha256": "3a0c572ae3628413cc1dee729f1cf181f016aa7452e297c090c2bed32e54809f"
  }
]);
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const reference=path.join(root,'research/protocol/reference');
const stem='nbt-path-java-1.21.1';
for(const artifact of fixedArtifacts)verify(path.join(root,artifact.path),artifact);
const sources=/** @type {Sources} */(JSON.parse(fs.readFileSync(path.join(reference,stem+'-sources.json'),'utf8')));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.brigadierVersion,'1.3.10');
assert.equal(sources.scope.caseCount,166);assert.equal(sources.runtime.coreClasses.length,32);
assert.ok(sources.runtime.coreClasses.every(entry=>entry.major===65));assert.equal(sources.notices.length,5);
assert.equal(sources.scope.legalInitialCursorsOnly,true);assert.equal(sources.scope.rawStringsOnly,true);
for(const key of ['fullConsumption','trim','tagQuery','tagMutation','serverStarted'])assert.equal(/** @type {Record<string,unknown>} */(sources.scope)[key],false);
/** @type {Map<string,string>} */const options=new Map();
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i],value=process.argv[i+1];
  assert.ok(['--client','--mappings','--libraries','--java','--javac'].includes(key),'未知参考复跑参数：'+key);
  assert.ok(value&&!options.has(key),'参考复跑参数缺失或重复：'+key);options.set(key,path.resolve(value));
}
for(const key of ['--client','--mappings','--libraries','--java','--javac'])assert.ok(options.has(key),'缺少参考复跑参数：'+key);
/** @param {string} file @param {Digest} expected */
function verify(file,expected){
  const bytes=fs.readFileSync(file);assert.equal(bytes.length,expected.bytes,'来源字节数不一致：'+file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'来源摘要不一致：'+file);
}
/** @param {string} key */
function option(key){const value=options.get(key);assert.ok(value,'缺少参考复跑参数：'+key);return value;}
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
for(const library of sources.libraries)verify(path.join(option('--libraries'),library.name),library);
for(const notice of sources.notices)verify(path.join(root,notice.path),notice);
for(const artifact of sources.artifacts)verify(path.join(root,artifact.path),artifact);
const rows=/** @type {InputRow[]} */(JSON.parse(fs.readFileSync(path.join(reference,stem+'-inputs.json'),'utf8')));
const expectedText=fs.readFileSync(path.join(reference,stem+'-results.jsonl'),'utf8');
const expected=expectedText.trimEnd().split('\n').map(line=>/** @type {ResultRow} */(JSON.parse(line)));
assert.equal(rows.length,166);assert.equal(expected.length,rows.length);assert.equal(new Set(rows.map(row=>row.name)).size,rows.length);
assert.ok(rows.every(row=>typeof row.raw==='string'&&Number.isInteger(row.cursor)&&row.cursor>=0&&row.cursor<=row.raw.length));
assert.ok(rows.every((row,index)=>row.name===expected[index].name&&row.raw===expected[index].raw&&row.cursor===expected[index].initialCursor));
const cwd=path.join(tmpdir(), 'craftbody-reference/nbt-path-java-1.21.1-replay'),classes=path.join(cwd,'classes');
fs.mkdirSync(classes,{recursive:true});
const classpath=[classes,option('--client'),...sources.libraries.map(library=>path.join(option('--libraries'),library.name))].join(path.delimiter);
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} stderrName */
function run(command,args,input,stderrName){
  const result=spawnSync(command,args,{cwd,encoding:'utf8',input,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
  fs.writeFileSync(path.join(cwd,stderrName),result.stderr??'','utf8');if(result.error)throw result.error;
  assert.equal(result.status,0,'参考进程失败：'+command+'\n'+result.stderr);return(result.stdout??'').replace(/\r\n/g,'\n');
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',classpath,'-d',classes,path.join(root,'research/protocol/probes/NbtPathProbe.java')],undefined,'compile.stderr.txt');
const identity=/** @type {RuntimeIdentity} */(JSON.parse(run(option('--java'),['-cp',classpath,'craftbody.research.NbtPathProbe','--identity'],undefined,'identity.stderr.txt')));
assert.deepEqual(identity,sources.runtime);
const actualText=run(option('--java'),['-cp',classpath,'craftbody.research.NbtPathProbe'],rows.map(row=>JSON.stringify(row)).join('\n')+'\n','probe.stderr.txt');
const actual=actualText.trimEnd().split('\n').map(line=>/** @type {ResultRow} */(JSON.parse(line)));
assert.equal(actual.length,rows.length);
for(let i=0;i<actual.length;i++)assert.equal(JSON.stringify(actual[i]),JSON.stringify(expected[i]),'官方参考差异：'+rows[i].name);
assert.equal(actualText,expectedText,'官方参考序列化字节存在差异');
/** @param {string} text */
function units(text){return Array.from({length:text.length},(_,index)=>text.charCodeAt(index));}
/** @type {Record<string,number>} */const statuses={};
/** @type {Record<string,number>} */const hardExceptionPhases={};
/** @type {Record<string,number>} */const nodeKinds={};
let maximumNodes=0,maximumMatcherContainerDepth=0,aliasCases=0;
for(const row of actual){
  assert.deepEqual(row.rawUnits,units(row.raw));assert.deepEqual(row.remainingUnits,units(row.remaining));
  assert.ok(Number.isInteger(row.cursor)&&row.cursor>=0&&row.cursor<=row.raw.length);
  assert.equal(row.remaining,row.raw.slice(row.cursor));
  statuses[row.status]=(statuses[row.status]??0)+1;
  if(row.phase)hardExceptionPhases[row.phase]=(hardExceptionPhases[row.phase]??0)+1;
  if(row.compiled){
    assert.equal(row.status,'success');assert.equal(row.compiled.original,row.raw.slice(row.initialCursor,row.cursor));
    assert.equal(row.compiled.nodeCount,row.compiled.nodes.length);assert.equal(row.compiled.estimatedPathDepth,row.compiled.nodeCount);
    assert.equal(new Set(row.compiled.nodes.map(node=>node.firstIdentityIndex)).size,row.compiled.positionMapSize);
    maximumNodes=Math.max(maximumNodes,row.compiled.nodeCount);let aliases=false;
    for(let i=0;i<row.compiled.nodes.length;i++){
      /** @type {Node} */const node=row.compiled.nodes[i];assert.ok(node.firstIdentityIndex>=0&&node.firstIdentityIndex<=i);
      assert.ok(node.originalPosition>=0&&node.originalPosition<=row.compiled.original.length);
      nodeKinds[node.kind]=(nodeKinds[node.kind]??0)+1;if(node.firstIdentityIndex<i)aliases=true;
      if(node.pattern){
        assert.equal(node.pattern.root,0);assert.equal(node.pattern.tags[0].id,10);
        assert.equal(node.pattern.tagCount,node.pattern.tags.length);
        maximumMatcherContainerDepth=Math.max(maximumMatcherContainerDepth,node.pattern.maxContainerDepth);
      }
    }
    if(aliases)aliasCases++;
  }
}
const profile={
  statuses,hardExceptionPhases,nodeKinds,zeroNodeCases:actual.filter(row=>row.compiled?.nodeCount===0).length,
  nonzeroInitialCursors:rows.filter(row=>row.cursor!==0).length,
  successWithRemaining:actual.filter(row=>row.status==='success'&&row.remaining!=='').length,
  aliasCases,maximumNodes,maximumMatcherContainerDepth,
  flatLongPathCases:rows.filter(row=>/^flat/.test(row.name)).length,matcherDepthCases:rows.filter(row=>/MatcherDepth/.test(row.name)).length,
};
for(const key of Object.keys(profile)){
  assert.deepEqual(/** @type {Record<string,unknown>} */(profile)[key],/** @type {Record<string,unknown>} */(sources.scope)[key]);
}
const report={minecraftVersion:sources.minecraftVersion,brigadierVersion:sources.brigadierVersion,caseCount:rows.length,matched:actual.length,coreClasses:identity.coreClasses.length,...profile,serverStarted:false};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualText,'utf8');
fs.writeFileSync(path.join(cwd,'identity.json'),JSON.stringify(identity,null,2)+'\n','utf8');
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n','utf8');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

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
/** @typedef {{name:string,mode:string,inner:string,variant?:string,next?:string,last?:string,default?:number,missing?:boolean,explicitNull?:boolean,missingNext?:boolean,missingLast?:boolean,constructorHard?:boolean,constructorNull?:boolean,defaultNull?:boolean}} Input */
/** @typedef {{name:string,status:string,trace:string[],constructorCalls:number,hasPartial?:boolean,phase?:string,exception?:string,message?:string|null,[key:string]:unknown}} Result */
/** @typedef {{resource:string,major:number,bytes:number,sha256:string}} ClassIdentity */
/** @typedef {{javaVersion:string,javaRuntimeVersion:string,javaVmName:string,javaVendor:string,opsClass:string,coreClasses:ClassIdentity[],dfuClasses:ClassIdentity[]}} Runtime */
/** @typedef {{minecraftVersion:string,dataFixerUpperVersion:string,client:Digest,mappings:Digest,runtime:Runtime,libraries:Library[],notices:Artifact[],artifacts:Artifact[],scope:{caseCount:number,statuses:Record<string,number>,byMode:Record<string,number>,byVariant:Record<string,number>,partialCases:number,ops:string,serverStarted:boolean,styleDecoded:boolean,componentDecoded:boolean,encodingObserved:boolean},implementationComparison:{strictCases:number,lenientCases:number,rawNullRecordCases:number,rawNullRecordNames:string[]}}} Sources */

const frozenDigests=Object.freeze({
  "probe": {
    "bytes": 12859,
    "sha256": "b18b027e4d194318ce451e84996ee3dd1b588cca2c5a91a283493971c5107589"
  },
  "inputs": {
    "bytes": 9681,
    "sha256": "a9963a2ccc985e64d88e9891eca246feb0cd95044e2ea3f262a06f52aecaacb5"
  },
  "results": {
    "bytes": 14260,
    "sha256": "0f4e868d4b93a328b58c6d21f10634daa17b4666184ef856130f1133d4aed38c"
  },
  "sources": {
    "bytes": 32794,
    "sha256": "b9089e0d22b290de6f076e9d17f1257135ed475e14745aadc5bed6c8f552476c"
  }
});
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stem='strict-optional-java-1.21.1',reference=path.join(root,'research/protocol/reference');
const probeRelativePath='research/protocol/probes/StrictOptionalProbe.java',className='craftbody.research.StrictOptionalProbe';
const names=Object.freeze(['--client','--mappings','--libraries','--java','--javac']);
/** @type {Map<string,string>} */const options=new Map();
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i],value=process.argv[i+1];assert.ok(names.includes(key),'未知复跑参数：'+key);
  assert.ok(value&&!options.has(key),'复跑参数缺失或重复：'+key);options.set(key,path.resolve(value));
}
for(const key of names)assert.ok(options.has(key),'缺少复跑参数：'+key);
/** @param {string} key */
function option(key){const value=options.get(key);assert.ok(value);return value;}
/** @param {string} relative */
function artifactPath(relative){
  assert.ok(!path.isAbsolute(relative));const resolved=path.resolve(root,relative),part=path.relative(root,resolved);
  assert.ok(part!==''&&!part.startsWith('..'+path.sep)&&part!=='..'&&!path.isAbsolute(part));return resolved;
}
/** @param {string} file @param {Digest} expected */
function verify(file,expected){
  assert.ok(Number.isSafeInteger(expected.bytes)&&expected.bytes>0&&/^[a-f0-9]{64}$/.test(expected.sha256),'固定文件身份缺失');
  const bytes=fs.readFileSync(file);assert.equal(bytes.length,expected.bytes,'字节数存在差异：'+file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,'摘要存在差异：'+file);
  if(expected.sha1!==undefined){assert.match(expected.sha1,/^[a-f0-9]{40}$/);assert.equal(createHash('sha1').update(bytes).digest('hex'),expected.sha1,'SHA-1存在差异：'+file);}
}
/** @param {Uint8Array} bytes */
function decode(bytes){return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
const fixed=Object.freeze([
  {path:probeRelativePath,...frozenDigests.probe},
  {path:'research/protocol/reference/'+stem+'-inputs.json',...frozenDigests.inputs},
  {path:'research/protocol/reference/'+stem+'-results.jsonl',...frozenDigests.results},
  {path:'research/protocol/reference/'+stem+'-sources.json',...frozenDigests.sources},
]);
for(const file of fixed){verify(artifactPath(file.path),file);const text=decode(fs.readFileSync(artifactPath(file.path)));assert.ok(text.endsWith('\n')&&!text.includes('\r'),'固定文件需要UTF-8/LF');}
const sources=/** @type {Sources} */(JSON.parse(decode(fs.readFileSync(path.join(reference,stem+'-sources.json')))));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.dataFixerUpperVersion,'8.0.16');
assert.equal(sources.client.bytes,26836906);assert.equal(sources.client.sha256,'499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99');
assert.equal(sources.mappings.bytes,9598610);assert.equal(sources.mappings.sha256,'140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec');
assert.equal(sources.runtime.javaVersion,'21.0.12.1');assert.equal(sources.runtime.javaRuntimeVersion,'21.0.12.1+1-LTS');
assert.equal(sources.runtime.javaVmName,'OpenJDK 64-Bit Server VM');assert.equal(sources.runtime.javaVendor,'Eclipse Adoptium');
assert.equal(sources.runtime.opsClass,'com.mojang.serialization.JavaOps');
assert.equal(sources.runtime.coreClasses.length,55);assert.ok(sources.runtime.coreClasses.every(row=>row.major===65));
assert.equal(new Set(sources.runtime.coreClasses.map(row=>row.resource)).size,55);
assert.equal(sources.runtime.dfuClasses.length,13);assert.ok(sources.runtime.dfuClasses.every(row=>row.major===61));
assert.equal(new Set(sources.runtime.dfuClasses.map(row=>row.resource)).size,13);
assert.ok(sources.runtime.dfuClasses.some(row=>row.resource==='com/mojang/serialization/codecs/OptionalFieldCodec.class'));
assert.equal(sources.scope.ops,'JavaOps.INSTANCE');assert.equal(sources.scope.serverStarted,false);
assert.equal(sources.scope.styleDecoded,false);assert.equal(sources.scope.componentDecoded,false);assert.equal(sources.scope.encodingObserved,false);
assert.equal(sources.scope.caseCount,75);assert.equal(sources.libraries.length,30);
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
assert.equal(new Set(sources.libraries.map(row=>row.name)).size,sources.libraries.length);
for(const row of sources.libraries){assert.ok(path.basename(row.name)===row.name&&/\.jar$/.test(row.name));verify(path.join(option('--libraries'),row.name),row);}
const noticePaths=[
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/client-mappings-header.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/dfu-upstream-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/gson-2.10.1-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-LICENSE.txt',
  'research/protocol/license-notices/sources/java-item-recursive-1.21.1/commons-lang3-3.14.0-NOTICE.txt',
];
assert.deepEqual(sources.notices.map(row=>row.path).sort(),noticePaths.sort());
for(const row of sources.notices)verify(artifactPath(row.path),row);
for(const row of sources.artifacts)verify(artifactPath(row.path),row);
assert.equal(sources.artifacts.length,3);
for(const entry of fixed.slice(0,3)){
  const records=sources.artifacts.filter(row=>row.path===entry.path);assert.equal(records.length,1);
  assert.equal(records[0].bytes,entry.bytes);assert.equal(records[0].sha256,entry.sha256);
}
const inputs=/** @type {Input[]} */(JSON.parse(decode(fs.readFileSync(path.join(reference,stem+'-inputs.json')))));
assert.equal(inputs.length,sources.scope.caseCount);assert.equal(new Set(inputs.map(row=>row.name)).size,inputs.length);
const modes=['field','record','requiredRecord','tripleRecord'],variants=['strict','lenient','strictDefault','lenientDefault'];
const states=['success','noPartial','partial','hard','null','partialNull'];
const booleanKeys=['missing','explicitNull','missingNext','missingLast','constructorHard','constructorNull','defaultNull'];
const inputKeys=['name','mode','inner','variant','next','last','default',...booleanKeys];
for(const row of inputs){
  assert.ok(row!==null&&typeof row==='object'&&!Array.isArray(row));assert.ok(Object.keys(row).every(key=>inputKeys.includes(key)));
  assert.ok(typeof row.name==='string'&&row.name!=='');assert.ok(modes.includes(row.mode));assert.ok(states.includes(row.inner));
  const variant=row.variant??'strict';assert.ok(variants.includes(variant));
  if(row.next!==undefined)assert.ok(states.includes(row.next));if(row.last!==undefined)assert.ok(states.includes(row.last));
  if(row.default!==undefined)assert.ok(Number.isInteger(row.default)&&row.default>=-2147483648&&row.default<=2147483647);
  for(const key of booleanKeys){const v=/** @type {Record<string,unknown>} */(row)[key];if(v!==undefined)assert.equal(typeof v,'boolean');}
  assert.ok(!(row.mode==='tripleRecord'&&variant.endsWith('Default')),'P3固定向量不使用默认投影');
}
/** @param {Uint8Array} bytes @returns {Result[]} */
function lines(bytes){
  const text=decode(bytes);assert.ok(text.endsWith('\n')&&!text.includes('\r'));
  const items=text.slice(0,-1).split('\n');assert.ok(items.every(row=>row!==''));return items.map(row=>/** @type {Result} */(JSON.parse(row)));
}
const expectedBytes=fs.readFileSync(path.join(reference,stem+'-results.jsonl')),expected=lines(expectedBytes);
assert.equal(expected.length,inputs.length);
const cwd=path.join(tmpdir(), 'craftbody-reference/strict-optional-java-1.21.1-replay');fs.mkdirSync(cwd,{recursive:true});
const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const cp=[classes,option('--client'),...sources.libraries.map(row=>path.join(option('--libraries'),row.name))].join(path.delimiter);
const env={...process.env};for(const key of ['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'])delete env[key];
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} label */
function run(command,args,input,label){
  const r=spawnSync(command,args,{cwd,env,input,maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe'],windowsHide:true});
  fs.writeFileSync(path.join(cwd,label+'.stderr.txt'),r.stderr??Buffer.alloc(0));
  if(r.error)throw r.error;assert.equal(r.status,0,decode(r.stderr??Buffer.alloc(0)));
  return Buffer.from(decode(r.stdout??Buffer.alloc(0)).replace(/\r\n/g,'\n'),'utf8');
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',cp,'-d',classes,artifactPath(probeRelativePath)],undefined,'compile');
const compiled=fs.readFileSync(path.join(classes,'craftbody/research/StrictOptionalProbe.class'));
assert.equal(compiled.readUInt32BE(0),0xcafebabe);assert.equal(compiled.readUInt16BE(6),61);
const runtime=/** @type {Runtime} */(JSON.parse(decode(run(option('--java'),['-cp',cp,className,'--identity'],undefined,'identity'))));
assert.deepEqual(runtime,sources.runtime,'Java21核心类或DFU运行身份存在差异');
const actualBytes=run(option('--java'),['-cp',cp,className],inputs.map(row=>JSON.stringify(row)).join('\n')+'\n','probe');
const actual=lines(actualBytes);assert.equal(actual.length,inputs.length);
for(let i=0;i<actual.length;i++)assert.deepEqual(actual[i],expected[i],'官方参考差异：'+inputs[i].name);
assert.ok(actualBytes.equals(expectedBytes),'官方参考序列化字节存在差异');
/** @type {Record<string,number>} */const statuses={};
/** @type {Record<string,number>} */const byMode={};
/** @type {Record<string,number>} */const byVariant={};
let partialCases=0,strictCases=0,lenientCases=0,rawNullRecordCases=0;
for(let i=0;i<actual.length;i++){
  const row=actual[i],input=inputs[i],variant=input.variant??'strict';assert.equal(row.name,input.name);
  assert.ok(['success','dataError','hardException'].includes(row.status));assert.ok(Array.isArray(row.trace)&&row.trace.every(item=>typeof item==='string'));
  assert.ok(Number.isSafeInteger(row.constructorCalls)&&row.constructorCalls>=0&&row.constructorCalls<=1);
  if(row.status==='hardException'){assert.ok(['operation','result'].includes(row.phase??''));assert.equal(typeof row.exception,'string');assert.ok(row.message===null||typeof row.message==='string');}
  if(row.status==='dataError'){assert.equal(typeof row.message,'string');assert.equal(typeof row.hasPartial,'boolean');}
  if(row.hasPartial)partialCases++;
  statuses[row.status]=(statuses[row.status]??0)+1;byMode[input.mode]=(byMode[input.mode]??0)+1;byVariant[variant]=(byVariant[variant]??0)+1;
  if(sources.implementationComparison.rawNullRecordNames.includes(input.name))rawNullRecordCases++;
  else if(variant.startsWith('lenient'))lenientCases++;else strictCases++;
}
assert.deepEqual(statuses,sources.scope.statuses);assert.deepEqual(byMode,sources.scope.byMode);assert.deepEqual(byVariant,sources.scope.byVariant);
assert.equal(partialCases,sources.scope.partialCases);
assert.equal(strictCases,54);assert.equal(lenientCases,20);assert.equal(rawNullRecordCases,1);
assert.equal(strictCases,sources.implementationComparison.strictCases);assert.equal(lenientCases,sources.implementationComparison.lenientCases);
assert.equal(rawNullRecordCases,sources.implementationComparison.rawNullRecordCases);
const report={minecraftVersion:'1.21.1',caseCount:inputs.length,matchedOfficialRows:actual.length,coreClasses:runtime.coreClasses.length,
  dfuClasses:runtime.dfuClasses.length,statuses,byMode,byVariant,partialCases,strictCases,lenientOfficialContrastCases:lenientCases,rawNullRecordOfficialContrastCases:rawNullRecordCases,byteMatched:true,styleDecoded:false,componentDecoded:false,serverStarted:false};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
fs.writeFileSync(path.join(cwd,'identity.json'),JSON.stringify(runtime,null,2)+'\n');
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

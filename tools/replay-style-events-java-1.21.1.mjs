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
/** @typedef {{name:string,kind:string,mode:string,input:string}} Input */
/** @typedef {{name:string,kind:string,mode:string,input:{value:string,units:number[]},inputStatus:string,decodeStatus?:string,constructionStatus?:string,[key:string]:unknown}} Result */
/** @typedef {{javaVersion:string,javaRuntimeVersion:string,javaVmName:string,javaVendor:string,coreClasses:{resource:string,major:number,bytes:number,sha256:string}[]}} Runtime */
/** @typedef {{name:{value:string,units:number[]},enumName:string,allowedFromServer:boolean}} Action */
/** @typedef {{clickActions:Action[],namedColors:unknown[]}} Catalog */
/** @typedef {{minecraftVersion:string,brigadierVersion:string,client:Digest,mappings:Digest,runtime:Runtime,libraries:Library[],notices:Artifact[],artifacts:Artifact[],catalog:Catalog,scope:{caseCount:number,statuses:Record<string,number>,byKind:Record<string,number>,byMode:Record<string,number>,serverStarted:boolean,clickExecuted:boolean}}} Sources */

const frozenDigests=Object.freeze({
  probe:Object.freeze({"bytes":17415,"sha256":"71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4"}),
  inputs:Object.freeze({"bytes":51130,"sha256":"aa1771ac4d40397f4af2127d5efdfcf64df38c9e7953103db036509f3a85b379"}),
  results:Object.freeze({"bytes":398035,"sha256":"ebc316afb6f2754b636bcd3e886ab66279e3079f69cc8a7d9ff8ebccced6728a"}),
  sources:Object.freeze({"bytes":43801,"sha256":"144821c3d1df205183a8f800d5fd386c8dc5c0b02b918eca65e7e94f4eddf4fd"}),
});
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stem='style-events-java-1.21.1',reference=path.join(root,'research/protocol/reference');
const probeRelativePath='research/protocol/probes/StyleEventsProbe.java',className='craftbody.research.StyleEventsProbe';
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
}
/** @param {Uint8Array} bytes */
function decode(bytes){return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
const fixed=Object.freeze([
  {path:probeRelativePath,...frozenDigests.probe},
  {path:'research/protocol/reference/'+stem+'-inputs.json',...frozenDigests.inputs},
  {path:'research/protocol/reference/'+stem+'-results.jsonl',...frozenDigests.results},
  {path:'research/protocol/reference/'+stem+'-sources.json',...frozenDigests.sources},
]);
for(const file of fixed)verify(artifactPath(file.path),file);
const sources=/** @type {Sources} */(JSON.parse(decode(fs.readFileSync(path.join(reference,stem+'-sources.json')))));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.brigadierVersion,'1.3.10');
assert.equal(sources.client.bytes,26836906);assert.equal(sources.client.sha256,'499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99');
assert.equal(sources.mappings.bytes,9598610);assert.equal(sources.mappings.sha256,'140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec');
assert.equal(sources.runtime.javaVersion,'21.0.12.1');assert.equal(sources.runtime.javaRuntimeVersion,'21.0.12.1+1-LTS');
assert.equal(sources.runtime.javaVmName,'OpenJDK 64-Bit Server VM');assert.equal(sources.runtime.javaVendor,'Eclipse Adoptium');
assert.equal(sources.runtime.coreClasses.length,50);assert.ok(sources.runtime.coreClasses.every(row=>row.major===65));
assert.equal(new Set(sources.runtime.coreClasses.map(row=>row.resource)).size,50);
assert.ok(sources.runtime.coreClasses.some(row=>row.resource==='java/lang/Integer.class'));
assert.ok(sources.runtime.coreClasses.some(row=>row.resource==='java/lang/CharacterData00.class'));
assert.equal(sources.catalog.namedColors.length,16);
assert.deepEqual(sources.catalog.clickActions.map(row=>row.name.value),['open_url','open_file','run_command','suggest_command','change_page','copy_to_clipboard']);
assert.deepEqual(sources.catalog.clickActions.filter(row=>row.allowedFromServer).map(row=>row.name.value),['open_url','run_command','suggest_command','change_page','copy_to_clipboard']);
assert.equal(sources.scope.serverStarted,false);assert.equal(sources.scope.clickExecuted,false);
assert.ok(Number.isSafeInteger(sources.scope.caseCount)&&sources.scope.caseCount>0);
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
for(const entry of fixed.slice(0,3)){
  const records=sources.artifacts.filter(row=>row.path===entry.path);assert.equal(records.length,1);
  assert.equal(records[0].bytes,entry.bytes);assert.equal(records[0].sha256,entry.sha256);
}
const inputs=/** @type {Input[]} */(JSON.parse(decode(fs.readFileSync(path.join(reference,stem+'-inputs.json')))));
assert.equal(inputs.length,sources.scope.caseCount);assert.equal(new Set(inputs.map(row=>row.name)).size,inputs.length);
assert.ok(inputs.every(row=>typeof row.name==='string'&&row.name!==''&&['color','click','style'].includes(row.kind)
  &&['json','nbt','wire','direct'].includes(row.mode)&&typeof row.input==='string'));
/** @param {Uint8Array} bytes @returns {Result[]} */
function lines(bytes){
  const text=decode(bytes);assert.ok(text.endsWith('\n')&&!text.includes('\r'));
  const items=text.slice(0,-1).split('\n');assert.ok(items.every(row=>row!==''));return items.map(row=>/** @type {Result} */(JSON.parse(row)));
}
const expectedBytes=fs.readFileSync(path.join(reference,stem+'-results.jsonl')),expected=lines(expectedBytes);
assert.equal(expected.length,inputs.length);
const cwd=path.join(tmpdir(), 'craftbody-reference/style-events-java-1.21.1-replay');fs.mkdirSync(cwd,{recursive:true});
const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const cp=[classes,option('--client'),...sources.libraries.map(row=>path.join(option('--libraries'),row.name))].join(path.delimiter);
const env={...process.env};for(const key of ['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'])delete env[key];
/** @param {string} command @param {string[]} args @param {string|undefined} input @param {string} label */
function run(command,args,input,label){
  const processResult=spawnSync(command,args,{cwd,env,input,maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']});
  fs.writeFileSync(path.join(cwd,label+'.stderr.txt'),processResult.stderr??Buffer.alloc(0));
  if(processResult.error)throw processResult.error;assert.equal(processResult.status,0,decode(processResult.stderr??Buffer.alloc(0)));
  return Buffer.from(decode(processResult.stdout??Buffer.alloc(0)).replace(/\r\n/g,'\n'),'utf8');
}
run(option('--javac'),['--release','17','-encoding','UTF-8','-cp',cp,'-d',classes,artifactPath(probeRelativePath)],undefined,'compile');
const runtime=/** @type {Runtime} */(JSON.parse(decode(run(option('--java'),['-cp',cp,className,'--identity'],undefined,'identity'))));
assert.deepEqual(runtime,sources.runtime,'运行时身份存在差异');
const catalog=/** @type {Catalog} */(JSON.parse(decode(run(option('--java'),['-cp',cp,className,'--catalog'],undefined,'catalog'))));
assert.deepEqual(catalog,sources.catalog,'官方颜色或动作目录存在差异');
const actualBytes=run(option('--java'),['-cp',cp,className],inputs.map(row=>JSON.stringify(row)).join('\n')+'\n','probe');
const actual=lines(actualBytes);assert.equal(actual.length,inputs.length);
for(let i=0;i<actual.length;i++)assert.deepEqual(actual[i],expected[i],'官方参考差异：'+inputs[i].name);
assert.ok(actualBytes.equals(expectedBytes),'官方参考序列化字节存在差异');
/** @param {string} text */
function units(text){return Array.from({length:text.length},(_,i)=>text.charCodeAt(i));}
/** @param {unknown} rootValue */
function checkUnits(rootValue){
  /** @type {unknown[]} */const pending=[rootValue];
  for(let i=0;i<pending.length;i++){
    const value=pending[i];if(value===null||typeof value!=='object')continue;
    if(Array.isArray(value)){pending.push(...value);continue;}
    const row=/** @type {Record<string,unknown>} */(value);
    if(typeof row.value==='string'&&Array.isArray(row.units))assert.deepEqual(row.units,units(row.value));
    pending.push(...Object.values(row));
  }
}
/** @type {Record<string,number>} */const statuses={};
/** @type {Record<string,number>} */const byKind={};
/** @type {Record<string,number>} */const byMode={};
for(let i=0;i<actual.length;i++){
  const row=actual[i],input=inputs[i];assert.equal(row.name,input.name);assert.equal(row.kind,input.kind);assert.equal(row.mode,input.mode);
  assert.equal(row.input.value,input.input);checkUnits(row);
  const status=row.decodeStatus??row.constructionStatus??row.inputStatus;statuses[status]=(statuses[status]??0)+1;
  byKind[row.kind]=(byKind[row.kind]??0)+1;byMode[row.mode]=(byMode[row.mode]??0)+1;
}
assert.deepEqual(statuses,sources.scope.statuses);assert.deepEqual(byKind,sources.scope.byKind);assert.deepEqual(byMode,sources.scope.byMode);
const report={minecraftVersion:'1.21.1',caseCount:inputs.length,matched:actual.length,coreClasses:runtime.coreClasses.length,
  namedColors:catalog.namedColors.length,clickActions:catalog.clickActions.length,statuses,byKind,byMode,byteMatched:true,clickExecuted:false,serverStarted:false};
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
fs.writeFileSync(path.join(cwd,'identity.json'),JSON.stringify(runtime,null,2)+'\n');
fs.writeFileSync(path.join(cwd,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');
process.stdout.write(JSON.stringify(report,null,2)+'\n');

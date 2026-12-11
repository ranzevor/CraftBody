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
/** @typedef {{javaVersion:string,javaRuntimeVersion:string,javaVendor:string,javaVmName:string,classes:{resource:string,major:number,bytes:number,sha256:string}[]}} Runtime */
/** @typedef {{minecraftVersion:string,dataFixerUpperVersion:string,client:Digest,mappings:Digest,libraries:Library[],notices:Artifact[],runtime:Runtime,artifacts:Artifact[],scope:{caseCount:number,originalCases:number,additionalCases:number,decode:Record<string,number>,partial:number,identityResources:number,serverStarted:boolean,hoverDecoded:boolean,componentEncodingObserved:boolean,textExpanded:boolean,compiledExpressionSnapshot:string}}} Sources */
/** @typedef {{name:string,mode:'json'|'nbt'|'wire',input:string}} Input */
/** @typedef {{name:string,inputStatus:string,decodeStatus:string,snapshotStatus?:string,hasPartial?:boolean}} Result */

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),stem='component-domain-java-1.21.1';
const frozen=[
  {
    "path": "research/protocol/probes/ComponentDomainProbe.java",
    "bytes": 10055,
    "sha256": "2f41dfc5cbd538e5a10c00d753e738269b76758df3d72b8457094fbebf2c2500"
  },
  {
    "path": "research/protocol/probes/StyleEventsProbe.java",
    "bytes": 17415,
    "sha256": "71178dd0dcf60f6a2102e583aec70fc1e7b313bf1e7f1d816800d6947187ece4"
  },
  {
    "path": "research/protocol/probes/ComponentTextProbe.java",
    "bytes": 17151,
    "sha256": "177c468e8e89322e06bdd03b09e32a0bcbb8b33b44d264e1fdde916ac8e19e1b"
  },
  {
    "path": "research/protocol/reference/component-domain-java-1.21.1-inputs.json",
    "bytes": 49879,
    "sha256": "6100cf15422ec92f886ff443d3311362a6cedcd433ef4f030f4f675badef32f6"
  },
  {
    "path": "research/protocol/reference/component-domain-java-1.21.1-results.jsonl",
    "bytes": 241700,
    "sha256": "ac60c8f9c0a58d312659e5ed0c13291b07a114acf32eef0b471946b5f17a4ebe"
  },
  {
    "path": "research/protocol/reference/component-domain-java-1.21.1-sources.json",
    "bytes": 22527,
    "sha256": "039bca776686e48dcbed79b5fe1e9fd4015e54715a7f7b680486bfe912bdebd2"
  }
];
const flags=['--client','--mappings','--libraries','--java','--javac'];
/** @type {Map<string,string>} */const options=new Map();
for(let index=2;index<process.argv.length;index+=2) {
  const key=process.argv[index],value=process.argv[index+1];
  assert.ok(flags.includes(key)&&value&&!options.has(key),'参数未知、缺失或重复：'+key);options.set(key,path.resolve(value));
}
for(const key of flags)assert.ok(options.has(key),'缺少参数：'+key);
/** @param {string} name */function option(name) {const value=options.get(name);assert.ok(value);return value;}
/** @param {Uint8Array} bytes */function decode(bytes) {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
/** @param {string} relative */
function artifact(relative) {
  assert.ok(!path.isAbsolute(relative));const absolute=path.resolve(root,relative),local=path.relative(root,absolute);
  assert.ok(local!==''&&local!=='..'&&!local.startsWith('..'+path.sep)&&!path.isAbsolute(local));return absolute;
}
/** @param {string} file @param {Digest} expected */
function verify(file,expected) {
  assert.ok(Number.isSafeInteger(expected.bytes)&&expected.bytes>0);assert.match(expected.sha256,/^[0-9a-f]{64}$/);
  const bytes=fs.readFileSync(file);assert.equal(bytes.length,expected.bytes,file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected.sha256,file);
  if(expected.sha1!==undefined)assert.equal(createHash('sha1').update(bytes).digest('hex'),expected.sha1,file);
}
for(const file of frozen) {
  verify(artifact(file.path),file);const text=decode(fs.readFileSync(artifact(file.path)));
  assert.ok(text.endsWith('\n')&&!text.includes('\r'),'固定文件需要UTF-8/LF');
}
const sources=/** @type {Sources} */(JSON.parse(decode(fs.readFileSync(artifact(frozen[5].path)))));
assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.dataFixerUpperVersion,'8.0.16');
assert.equal(sources.client.sha256,'499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99');
assert.equal(sources.mappings.sha256,'140c47931cccc8fc9e4c22d7603e2d714d1a953a146f51ea7397d95c955536ec');
verify(option('--client'),sources.client);verify(option('--mappings'),sources.mappings);
assert.equal(sources.libraries.length,30);assert.equal(new Set(sources.libraries.map(row=>row.name)).size,30);
for(const library of sources.libraries) {
  assert.ok(path.basename(library.name)===library.name&&library.name.endsWith('.jar'));verify(path.join(option('--libraries'),library.name),library);
}
const notices=['client-mappings-header.txt','dfu-upstream-LICENSE.txt','gson-2.10.1-LICENSE.txt',
  'commons-lang3-3.14.0-LICENSE.txt','commons-lang3-3.14.0-NOTICE.txt'].map(n=>'research/protocol/license-notices/sources/java-item-recursive-1.21.1/'+n);
assert.deepEqual(sources.notices.map(row=>row.path).sort(),notices.sort());for(const file of sources.notices)verify(artifact(file.path),file);
assert.equal(sources.artifacts.length,5);
for(const file of frozen.slice(0,5)) {
  const match=sources.artifacts.filter(row=>row.path===file.path);assert.equal(match.length,1);
  assert.equal(match[0].bytes,file.bytes);assert.equal(match[0].sha256,file.sha256);verify(artifact(match[0].path),match[0]);
}
const runtime=sources.runtime;assert.equal(runtime.javaVersion,'21.0.12.1');assert.equal(runtime.javaRuntimeVersion,'21.0.12.1+1-LTS');
assert.equal(runtime.javaVendor,'Eclipse Adoptium');assert.equal(runtime.javaVmName,'OpenJDK 64-Bit Server VM');
assert.equal(runtime.classes.length,46);assert.equal(new Set(runtime.classes.map(row=>row.resource)).size,46);
for(const row of runtime.classes)assert.equal(row.major,row.resource.startsWith('com/google/gson/')?51:row.resource.startsWith('com/mojang/brigadier/')?52:row.resource.startsWith('com/mojang/')?61:65);
assert.equal(sources.scope.caseCount,337);assert.equal(sources.scope.originalCases,239);assert.equal(sources.scope.additionalCases,98);
assert.equal(sources.scope.identityResources,46);assert.equal(sources.scope.compiledExpressionSnapshot,'presence');
for(const flag of ['serverStarted','hoverDecoded','componentEncodingObserved','textExpanded'])assert.equal(/** @type {any} */(sources.scope)[flag],false);
const inputs=/** @type {Input[]} */(JSON.parse(decode(fs.readFileSync(artifact(frozen[3].path)))));
assert.equal(inputs.length,337);assert.equal(new Set(inputs.map(row=>row.name)).size,337);
for(const row of inputs){assert.ok(row&&typeof row==='object'&&!Array.isArray(row));assert.ok(Object.keys(row).every(k=>['name','mode','input'].includes(k)));assert.ok(typeof row.name==='string'&&row.name!==''&&typeof row.input==='string');assert.ok(['json','nbt','wire'].includes(row.mode));}
/** @param {Uint8Array} bytes @returns {Result[]} */
function lines(bytes) {
  const text=decode(bytes);assert.ok(text.endsWith('\n')&&!text.includes('\r'));
  return text.slice(0,-1).split('\n').map(line=>{assert.ok(line!=='');return /** @type {Result} */(JSON.parse(line));});
}
const expectedBytes=fs.readFileSync(artifact(frozen[4].path)),expected=lines(expectedBytes);assert.equal(expected.length,inputs.length);
expected.forEach((row,index)=>assert.equal(row.name,inputs[index].name));
const cwd=path.join(tmpdir(), 'craftbody-reference/'+stem+'-replay');fs.mkdirSync(cwd,{recursive:true});const classes=fs.mkdtempSync(path.join(cwd,'classes-'));
const libraries=sources.libraries.map(row=>path.join(option('--libraries'),row.name));
const env={...process.env};for(const key of Object.keys(env))if(['CLASSPATH','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS'].includes(key.toUpperCase()))delete env[key];
/** @param {string} binary @param {string[]} args @param {string} name @param {string} [input] */
function execute(binary,args,name,input) {
  const run=spawnSync(binary,args,{cwd,env,input:input===undefined?undefined:Buffer.from(input),maxBuffer:64*1024*1024,timeout:120000});
  fs.writeFileSync(path.join(cwd,name+'-stderr.txt'),run.stderr??Buffer.alloc(0));assert.ifError(run.error);
  assert.equal(run.signal,null);assert.equal(run.status,0,name);const bytes=run.stdout??Buffer.alloc(0);
  fs.writeFileSync(path.join(cwd,name+'-stdout.txt'),bytes);return bytes;
}
execute(option('--javac'),['--release','17','-encoding','UTF-8','-cp',libraries.join(path.delimiter),'-d',classes,...frozen.slice(0,3).map(row=>artifact(row.path))],'compile');
for(const name of ['StyleEventsProbe','ComponentTextProbe','ComponentDomainProbe'])assert.equal(fs.readFileSync(path.join(classes,'craftbody/research/'+name+'.class')).readUInt16BE(6),61);
const args=['-cp',[classes,option('--client'),...libraries].join(path.delimiter),'craftbody.research.ComponentDomainProbe'];
assert.deepEqual(JSON.parse(decode(execute(option('--java'),[...args,'--identity'],'identity'))),runtime);
const actualBytes=Buffer.from(decode(execute(option('--java'),args,'cases',inputs.map(row=>JSON.stringify(row)).join('\n')+'\n')).replace(/\r\n/g,'\n'));
const actual=lines(actualBytes);assert.deepEqual(actual,expected);assert.deepEqual(actualBytes,expectedBytes);
const count=Object.fromEntries(['success','dataError','hardException'].map(status=>[status,actual.filter(row=>row.decodeStatus===status).length]));
assert.deepEqual(count,{success:242,dataError:84,hardException:11});assert.deepEqual(sources.scope.decode,count);
assert.ok(actual.every(row=>row.inputStatus==='success'&&row.snapshotStatus===undefined));
const partial=actual.filter(row=>row.hasPartial===true).length;assert.equal(partial,22);assert.equal(sources.scope.partial,partial);
fs.writeFileSync(path.join(cwd,'actual.jsonl'),actualBytes);
const report={caseCount:337,count,partial,identityResources:46,jsonlBytes:'match'};
fs.writeFileSync(path.join(cwd,'report.json'),JSON.stringify(report,null,2)+'\n');process.stdout.write(JSON.stringify(report)+'\n');

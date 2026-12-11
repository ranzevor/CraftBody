import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {resolve,delimiter} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const args=Object.create(null);
for(let i=2;i<process.argv.length;i+=2){
 const key=process.argv[i],value=process.argv[i+1];
 if(!['--java','--javac','--client','--mappings','--libraries','--group'].includes(key)||!value||Object.hasOwn(args,key))throw Error('需要唯一的 --java --javac --client --mappings --libraries 路径。');
 args[key]=key==='--group'?value:resolve(value);
}
if(!['--java','--javac','--client','--mappings','--libraries'].every(key=>Object.hasOwn(args,key)))throw Error('缺少官方观察复跑参数。');
const fixed=JSON.parse(readFileSync(resolve(root,'research/protocol/reference/network-item-java-1.21.1-sources.json'),'utf8'));
/** @param {string} path @param {{sha256:string,bytes?:number}} identity */
function verify(path,identity){
 const data=readFileSync(path);assert.equal(createHash('sha256').update(data).digest('hex'),identity.sha256,path);
 if(identity.bytes!==undefined)assert.equal(data.length,identity.bytes,path);return data;
}
verify(args['--client'],fixed.client);verify(args['--mappings'],fixed.mappings);
const libraries=fixed.libraries.map((/** @type {{name:string,sha256:string,bytes:number}} */item)=>{const path=resolve(args['--libraries'],item.name);verify(path,item);return path;});
const probe=resolve(root,'research/protocol/probes/NetworkItemProbe.java');verify(probe,fixed.probe);
const temp=resolve(tmpdir(), 'craftbody-reference');mkdirSync(temp,{recursive:true});
const output=mkdtempSync(resolve(temp,'network-item-reference-'));
const classpath=[output,args['--client'],...libraries].join(delimiter);
/** @type {object[]} */const commands=[];
/** @param {string} name @param {string} program @param {string[]} argv @param {Buffer} [input] */
function run(name,program,argv,input){
 const startedAt=new Date().toISOString();
 const result=spawnSync(program,argv,{cwd:output,input,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
 const stdout=result.stdout??Buffer.alloc(0),stderr=result.stderr??Buffer.alloc(0);
 writeFileSync(resolve(output,name+'.stdout'),stdout);writeFileSync(resolve(output,name+'.stderr'),stderr);
 const identity=(/** @type {Buffer} */bytes)=>({bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
 commands.push({name,program,argv,startedAt,exitCode:result.status,signal:result.signal,stdout:identity(stdout),stderr:identity(stderr)});
 writeFileSync(resolve(output,'commands.json'),JSON.stringify(commands,null,2)+'\n');
 if(result.error)throw result.error;
 if(result.status!==0)throw Error(name+' exit '+result.status+': '+stderr.toString('utf8'));
 return stdout;
}
const version=run('java-version',args['--java'],['--version']).toString('utf8');
assert.match(version,/^(?:openjdk|java) 21(?:[. ]|$)/);
run('compile',args['--javac'],['--release','21','-encoding','UTF-8','-cp',classpath,'-d',output,probe]);
const groups=fixed.scope.groups.map((/** @type {{name:string}} */entry)=>entry.name);
assert.ok(groups.every((/** @type {string} */name)=>/^[a-z]+(?:-[a-z]+)*$/.test(name))&&new Set(groups).size===groups.length);
if(args['--group']!==undefined&&!groups.includes(args['--group']))throw Error('没有此官方观察组。');
const selected=args['--group']===undefined?groups:[args['--group']];
let cases=0;
for(const name of selected){
 const group=name==='base'?'':name+'-';
 const prefix='research/protocol/reference/network-item-java-1.21.1-'+group;
 const input=readFileSync(resolve(root,prefix+'inputs.jsonl'));
 const expectedBytes=readFileSync(resolve(root,prefix+'observations.jsonl'));
 const expected=expectedBytes.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));
 const scope=fixed.scope.groups.find((/** @type {{name:string}} */entry)=>entry.name===(group.slice(0,-1)||'base'));
 assert.ok(scope);
 for(const [bytes,identity] of [[input,scope.inputs],[expectedBytes,scope.observations]]){
  assert.equal(bytes.length,identity.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),identity.sha256);
 }
 assert.equal(scope.cases,expected.length);cases+=expected.length;
 assert.equal(scope.success,expected.filter(row=>row.success===true).length);
 assert.equal(scope.dataResultErrors,expected.filter(row=>Object.hasOwn(row,'error')).length);
 assert.equal(scope.thrown,expected.filter(row=>Object.hasOwn(row,'thrown')).length);
 const actual=run(group+'observations',args['--java'],['-Xmx512m','-cp',classpath,'craftbody.research.NetworkItemProbe'],input).toString('utf8').split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
 assert.deepEqual(actual,expected);
}
process.stdout.write('官方1.21.1观察复跑通过：'+selected.join('/')+'，'+cases+'项；原始输出：'+output+'\n');

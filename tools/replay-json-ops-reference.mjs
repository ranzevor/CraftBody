import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/JsonOpsProbe.java';
const inputs='research/protocol/reference/json-ops-java-1.21.1-inputs.json';
const results='research/protocol/reference/json-ops-java-1.21.1-results.jsonl';
const sources='research/protocol/reference/json-ops-java-1.21.1-sources.json';
const artifacts=Object.freeze({
  [source]:'465642effd0b69130157e2a755df58cbb8fb259d86435beb9672a0911634b761',
  [inputs]:'7d336b2c23673280db10cd78dc4adb69bd7b088a71ad07d9e12faa252d775ce5',
  [results]:'48cd4da6d4e1ad4b96cffb894ed39982bdcada5b3d5dd61e82d6d32765c012ce',
  [sources]:'1c4c4b5f4a20cdf0fb0076a1adb297a7ebdadb8e507ea12fcbba8d53dc47809f',
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java','gson','dfu','guava'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('JsonOps 复跑需要唯一的 --javac、--java、--gson、--dfu 和 --guava 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==5)throw new Error('JsonOps 复跑缺少 Java 编译器、Java 21 或固定参考库路径。');
  return values;
}
/** @param {string} path @param {string} expected */
async function verify(path,expected) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'JsonOps 参考摘要不符：'+path);
  return bytes;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}
try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts))await verify(resolve(root,path),expected);
  const fixed=JSON.parse(await readFile(resolve(root,sources),'utf8'));
  assert.equal(fixed.minecraftVersion,'1.21.1');
  for(const library of fixed.libraries) {
    const bytes=await verify(args[library.role],library.sha256);assert.equal(bytes.length,library.bytes);
  }
  assert.equal(fixed.libraries.length,3);
  const version=execFileSync(args.java,['--version'],{encoding:'utf8'});
  assert.match(version,/^(?:openjdk|java) 21(?:[. ]|$)/,'JsonOps 参考运行时需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/json-ops-reference-replay');await mkdir(output,{recursive:true});
  const classpath=[output,args.gson,args.dfu,args.guava].join(delimiter);
  execFileSync(args.javac,['-encoding','UTF-8','--release','17','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  const identity=JSON.parse(execFileSync(args.java,['-cp',classpath,'craftbody.research.JsonOpsProbe','--runtime-identity'],{encoding:'utf8'}));
  assert.deepEqual(identity,fixed.javaRuntime,'JsonOps 参考的 Java 核心类身份不符。');
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,53);assert.equal(new Set(rows.map((/** @type {{name:string}} */row)=>row.name)).size,53);
  const actual=execFileSync(args.java,['-cp',classpath,'craftbody.research.JsonOpsProbe'],{
    encoding:'utf8',input:rows.map((/** @type {unknown} */row)=>JSON.stringify(row)).join('\n')+'\n',
    maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],
  });
  const expected=records(await readFile(resolve(root,results),'utf8'));
  assert.equal(expected.length,53);assert.equal(expected.filter(row=>row.accepted).length,53);
  assert.equal(expected.filter(row=>row.converted).length,31);assert.equal(expected.filter(row=>row.convertedException).length,22);
  assert.deepEqual(records(actual),expected,'JsonOps / BigDecimal 结果与固定参考不同。');
  process.stdout.write('Java 21 / Gson 2.10.1 / DFU 8.0.16 JsonOps 参考复跑通过：53 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

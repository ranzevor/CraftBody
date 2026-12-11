import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/NbtJavaProbe.java';
const inputs='research/protocol/reference/nbt-java-ops-java-1.21.1-inputs.json';
const results='research/protocol/reference/nbt-java-ops-java-1.21.1-results.jsonl';
const sources='research/protocol/reference/nbt-java-ops-java-1.21.1-sources.json';
const artifacts=Object.freeze({
  [source]:'2ab25a4ecb3421ed4c9314bcb150ce05bdfb383882aeb463d7604a8ab3bf1175',
  [inputs]:'1d4014fa16b8053edce0448db902ff926c71687289c2a8b1f2f78f42c7e2975c',
  [results]:'c0ce4f510071d595819dd3a38ade1aa9cf29f82252afc03799607f78e95b35ba',
  [sources]:'455ed67c1472135bf77c20838760b448a35043ca4a8dbd9544836dc90abb3904',
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java','client','mappings','libraries'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('NBT Java 转换复跑需要唯一的 --javac、--java、--client、--mappings 和 --libraries 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==5)throw new Error('NBT Java 转换复跑缺少编译器、Java 21、客户端、映射或研究库目录。');
  return values;
}
/** @param {string} path @param {string} expected */
async function verify(path,expected) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'NBT Java 转换参考摘要不符：'+path);
  return bytes;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}
try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected]of Object.entries(artifacts))await verify(resolve(root,path),expected);
  const fixed=JSON.parse(await readFile(resolve(root,sources),'utf8'));
  assert.equal(fixed.minecraftVersion,'1.21.1');
  await verify(args.client,fixed.client.sha256);await verify(args.mappings,fixed.mappings.sha256);
  /** @type {string[]} */const libraries=[];
  for(const library of fixed.libraries) {
    const path=resolve(args.libraries,library.name),bytes=await verify(path,library.sha256);
    assert.equal(bytes.length,library.bytes);libraries.push(path);
  }
  assert.equal(libraries.length,30);
  const version=execFileSync(args.java,['--version'],{encoding:'utf8'});
  assert.match(version,/^(?:openjdk|java) 21(?:[. ]|$)/,'NBT Java 转换参考需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/nbt-java-ops-reference-replay');await mkdir(output,{recursive:true});
  const classpath=[output,args.client,...libraries].join(delimiter);
  execFileSync(args.javac,['-encoding','UTF-8','--release','17','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  const identity=JSON.parse(execFileSync(args.java,['-cp',classpath,'craftbody.research.NbtJavaProbe','--runtime-identity'],{encoding:'utf8',cwd:output}));
  assert.deepEqual(identity,fixed.javaRuntime,'NBT Java 转换参考的 Java 核心类身份不符。');
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,592);assert.equal(new Set(rows.map((/** @type {{name:string}} */row)=>row.name)).size,592);
  assert.equal(rows.filter((/** @type {{name:string}} */row)=>row.name.startsWith('number-')).length,308);
  assert.equal(rows.filter((/** @type {{name:string}} */row)=>row.name.startsWith('empty-list-')).length,256);
  const actual=execFileSync(args.java,['-cp',classpath,'craftbody.research.NbtJavaProbe'],{
    encoding:'utf8',cwd:output,input:rows.map((/** @type {unknown} */row)=>JSON.stringify(row)).join('\n')+'\n',
    maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe'],
  });
  const expected=records(await readFile(resolve(root,results),'utf8'));
  assert.equal(expected.length,592);assert.equal(expected.filter(row=>row.converted).length,592);
  assert.deepEqual(records(actual),expected,'官方 NbtOps.convertTo(JavaOps) 结果与固定参考不同。');
  process.stdout.write('Java 1.21.1 NbtOps / JavaOps 转换参考复跑通过：592 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');process.exitCode=1;
}

import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/ItemRecursiveProbe.java';
const inputs='research/protocol/reference/item-recursive-java-1.21.1-inputs.json';
const results='research/protocol/reference/item-recursive-java-1.21.1-results.jsonl';
const sources='research/protocol/reference/item-recursive-java-1.21.1-sources.json';
const artifacts=Object.freeze({
  [source]:'29b58348a0f146949aa2dcaa873a7a3e134b453e91e8b7b0dfe2517b7b80d893',
  [inputs]:'9072d4adf03311ce98619ebd25c32abca814277f037c6bf3b3435baba39ea6b4',
  [results]:'cdd86ae2e7f76de8ca4862f0e48ca8994603cc5340db2a387c61a9a89608daee',
  [sources]:'09a6a8ea2a74e5c3678e1e9d2b522dd3b03de2ae0b4258ecdf6e1b5cd94d63c6',
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java','client','mappings','libraries'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('递归物品复跑需要唯一的 --javac、--java、--client、--mappings 和 --libraries 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==5)throw new Error('递归物品复跑缺少 Java 编译器、Java 21、客户端、映射或研究库目录。');
  return values;
}
/** @param {string} path @param {string} expected */
async function verify(path,expected) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'递归物品参考摘要不符：'+path);
  return bytes;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}

try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts))await verify(resolve(root,path),expected);
  const fixed=JSON.parse(await readFile(resolve(root,sources),'utf8'));
  assert.equal(fixed.minecraftVersion,'1.21.1');
  const client=await verify(args.client,fixed.client.sha256);
  const mappings=await verify(args.mappings,fixed.mappings.sha256);
  assert.equal(client.length,fixed.client.bytes);assert.equal(mappings.length,fixed.mappings.bytes);
  for(const notice of fixed.notices) {
    const bytes=await verify(resolve(root,notice.path),notice.sha256);
    assert.equal(bytes.length,notice.bytes);
  }
  assert.equal(fixed.notices.length,5);
  /** @type {string[]} */const libraries=[];
  for(const library of fixed.libraries) {
    const path=resolve(args.libraries,library.name);
    const bytes=await verify(path,library.sha256);assert.equal(bytes.length,library.bytes);
    libraries.push(path);
  }
  assert.equal(libraries.length,30);
  const javaVersion=execFileSync(args.java,['--version'],{encoding:'utf8'});
  assert.match(javaVersion,/^(?:openjdk|java) 21(?:[. ]|$)/,'递归物品参考运行时需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/item-recursive-reference-replay');await mkdir(output,{recursive:true});
  const classpath=[output,args.client,...libraries].join(delimiter);
  execFileSync(args.javac,['-encoding','UTF-8','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,93);assert.equal(new Set(rows.map((/** @type {{name:string}} */row)=>row.name)).size,93);
  const actual=execFileSync(args.java,['-cp',classpath,'craftbody.research.ItemRecursiveProbe'],{
    encoding:'utf8',input:rows.map((/** @type {unknown} */row)=>JSON.stringify(row)).join('\n')+'\n',
    maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],
  });
  const expected=records(await readFile(resolve(root,results),'utf8'));
  assert.equal(expected.length,93);
  assert.equal(expected.filter(row=>row.success).length,57);
  assert.equal(expected.filter(row=>row.error).length,29);
  assert.equal(expected.filter(row=>row.thrown).length,7);
  assert.deepEqual(records(actual),expected,'递归物品 JsonOps 输出与固定参考不同。');
  process.stdout.write('Java 1.21.1 递归物品持久化 CODEC / JsonOps 参考复跑通过：93 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

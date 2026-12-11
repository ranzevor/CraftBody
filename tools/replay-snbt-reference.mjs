import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/SnbtProbe.java';
const inputs='research/protocol/reference/snbt-java-1.21.1-inputs.json';
const results='research/protocol/reference/snbt-java-1.21.1-results.jsonl';
const sources='research/protocol/reference/snbt-java-1.21.1-sources.json';
const artifacts=Object.freeze({
  [source]:'6b43a755d1591c7723bdfe7221773a57c2a2e82be417d65724c9a1ac768f1292',
  [inputs]:'3681bfc08d06f1e19340c61eb8f430de134bbdef26cfd2503903f97efcfdf797',
  [results]:'70b87166a5e99a940a30c1e090a59c5ca2d5a02a922072626b56513ce54d17cb',
  [sources]:'33395b90845bf81c38a35090f385cd43136c1d84cb343e178955a6974ece20a2',
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java','client','mappings','libraries'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('SNBT 复跑需要唯一的 --javac、--java、--client、--mappings 和 --libraries 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==5)throw new Error('SNBT 复跑缺少 Java 编译器、Java 21、客户端、映射或研究库目录。');
  return values;
}
/** @param {string} path @param {string} expected */
async function verify(path,expected) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'SNBT 参考摘要不符：'+path);
  return bytes;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}

try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts))await verify(resolve(root,path),expected);
  const fixed=JSON.parse(await readFile(resolve(root,sources),'utf8'));
  assert.equal(fixed.minecraftVersion,'1.21.1');
  await verify(args.client,fixed.client.sha256);await verify(args.mappings,fixed.mappings.sha256);
  /** @type {string[]} */const libraries=[];
  for(const library of fixed.libraries) {
    const path=resolve(args.libraries,library.name);
    const bytes=await verify(path,library.sha256);assert.equal(bytes.length,library.bytes);
    libraries.push(path);
  }
  assert.equal(libraries.length,30);
  const javaVersion=execFileSync(args.java,['--version'],{encoding:'utf8'});
  assert.match(javaVersion,/^(?:openjdk|java) 21(?:[. ]|$)/,'SNBT 参考运行时需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/snbt-reference-replay');await mkdir(output,{recursive:true});
  const classpath=[output,args.client,...libraries].join(delimiter);
  execFileSync(args.javac,['-encoding','UTF-8','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,174);
  const actual=execFileSync(args.java,['-cp',classpath,'craftbody.research.SnbtProbe'],{
    encoding:'utf8',input:rows.map((/** @type {unknown} */row)=>JSON.stringify(row)).join('\n')+'\n',
    maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],
  });
  const expected=records(await readFile(resolve(root,results),'utf8'));
  assert.equal(expected.length,174);
  assert.deepEqual(records(actual),expected,'SNBT/Brigadier 输出与固定参考不同。');
  process.stdout.write('Java 1.21.1 TagParser / Brigadier 1.3.10 参考复跑通过：174 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

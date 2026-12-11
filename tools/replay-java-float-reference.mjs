import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/FloatParseProbe.java';
const inputs='research/protocol/reference/java-float-decimal-inputs.json';
const results='research/protocol/reference/java-float-decimal-results.jsonl';
const artifacts=Object.freeze({
  [source]:'2e9258761eee786a8942f081e6a600aaff747e143603648f97ae30d71e542c1c',
  [inputs]:'f6eaa8f60361e5d10d0a70d29976fa1e9c4a805fb0a49cd7a084c2a99697f7f9',
  [results]:'43f0ef674a05672ee66e984fcf7f0d4a4a51db24e8c24e51129bfd8ccc902343',
});
const gsonSha256='4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593';

/** @param {string[]} argumentsList */
function readArguments(argumentsList) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<argumentsList.length;index+=2) {
    const argument=argumentsList[index],name=argument.slice(2),value=argumentsList[index+1];
    if(!argument.startsWith('--')||!['javac','java','gson'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('浮点参考复跑需要唯一的 --javac、--java 和 --gson 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==3)throw new Error('浮点参考复跑缺少编译器、Java 21 或 Gson 2.10.1 路径。');
  return values;
}

/** @param {string} path @param {string} expected @param {boolean} [text] */
async function verify(path,expected,text=false) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'浮点参考摘要不符：'+path);
  if(text) {
    assert.equal(bytes.includes(13),false,'浮点参考文本必须采用 LF：'+path);
    assert.equal(bytes.at(-1),10,'浮点参考文本必须保留终止换行：'+path);
  }
  return bytes;
}

try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts))await verify(resolve(root,path),expected,true);
  await verify(args.gson,gsonSha256);
  const javaVersion=execFileSync(args.java,['--version'],{encoding:'utf8',stdio:'pipe'});
  assert.match(javaVersion,/^(?:openjdk|java) 21(?:[. ]|$)/,'浮点参考运行时需要 Java 21。');
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,5801);
  assert.equal(new Set(rows.map((/** @type {{id:string}} */row)=>row.id)).size,5801);
  const expectedText=await readFile(resolve(root,results),'utf8');
  const expected=expectedText.trimEnd().split('\n');
  assert.equal(expected.length,5801);
  const output=resolve(tmpdir(), 'craftbody-reference/java-float-reference-replay');await mkdir(output,{recursive:true});
  const classpath=[output,args.gson].join(delimiter);
  execFileSync(args.javac,['--release','17','-encoding','UTF-8','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  const actual=execFileSync(args.java,['-cp',classpath,'craftbody.research.FloatParseProbe'],{
    encoding:'utf8',input:rows.map((/** @type {unknown} */row)=>JSON.stringify(row)).join('\n')+'\n',
    maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],
  }).replace(/\r\n/g,'\n');
  assert.equal(actual.endsWith('\n'),true,'Java 浮点参考缺少终止换行。');
  const actualRows=actual.slice(0,-1).split('\n');
  assert.equal(actualRows.length,5801,'Java 浮点参考输出数量不同。');
  for(let index=0;index<expected.length;index++) {
    if(actualRows[index]!==expected[index]) {
      throw new Error('Java 浮点参考第 '+(index+1)+' 项（'+rows[index].id+'）与固定结果不同。');
    }
  }
  assert.equal(createHash('sha256').update(actual).digest('hex'),artifacts[results]);
  process.stdout.write('Java 21 Float.parseFloat 参考复跑通过：5801 项。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

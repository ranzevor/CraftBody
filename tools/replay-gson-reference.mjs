import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { delimiter,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/GsonJsonProbe.java';
const inputs='research/protocol/reference/gson-json-2.10.1-inputs.json';
const results='research/protocol/reference/gson-json-2.10.1-results.jsonl';
const unicodeInputs='research/protocol/reference/gson-json-2.10.1-unicode-inputs.json';
const unicodeResults='research/protocol/reference/gson-json-2.10.1-unicode-results.jsonl';
const referencePacks=Object.freeze([{inputs,results,count:156},{inputs:unicodeInputs,results:unicodeResults,count:36}]);
const artifacts=Object.freeze({
  [unicodeInputs]:'b5b8c0d767222d0d9efe68ac0ccfaaf5faf82e5fc7fa1fd8c3d381d15681abbc',
  [unicodeResults]:'03f3938cfb752206a53defb2e20bc4dda01e5d2f0cb7ba88b68f71f4daccec21',
  [source]:'c26ae74bb456a70cdd1b33cae4566b47174c1a1c7cf7775e88e60e4898da1614',
  [inputs]:'8f70983e77ed9349d07c0b0d43d8da498f4f08f36214460ab02d32c3f73f6b7b',
  [results]:'0b669937e7002d43a6e7e3a4110c6a5eb279cc7ab3440f26d517bbbea716b116',
});
const libraries=Object.freeze({
  gson:'4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593',
  dfu:'ffc138bc2596c291781b0d5e211ccac51f0f2345f27fc2742f335cedf7e2870d',
  guava:'bc65dea7cfd9e4dacf8419d8af0e741655857d27885bb35d943d7187fc3a8fce',
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java','gson','dfu','guava'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('复跑需要唯一的 --javac、--java、--gson、--dfu 和 --guava 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==5)throw new Error('复跑缺少 Java 编译器、Java 21 或固定参考库路径。');
  return values;
}
/** @param {string} path @param {string} expected */
async function verify(path,expected) {
  const bytes=await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'参考输入摘要不符：'+path);
  return bytes;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}

try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts))await verify(resolve(root,path),expected);
  for(const [name,expected] of Object.entries(libraries))await verify(args[name],expected);
  const javaVersion=execFileSync(args.java,['--version'],{encoding:'utf8'});
  assert.match(javaVersion,/^(?:openjdk|java) 21(?:[. ]|$)/,'参考运行时需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/gson-json-reference-replay');
  await mkdir(output,{recursive:true});
  const classpath=[args.gson,args.dfu,args.guava,output].join(delimiter);
  execFileSync(args.javac,['-encoding','UTF-8','-cp',classpath,'-d',output,resolve(root,source)],{stdio:'pipe'});
  for(const pack of referencePacks) {
    const rows=JSON.parse(await readFile(resolve(root,pack.inputs),'utf8'));
    assert.equal(rows.length,pack.count);
    assert.equal(new Set(rows.map((/** @type {{name:string}} */row)=>row.name)).size,pack.count);
    const actual=execFileSync(args.java,['-cp',classpath,'GsonJsonProbe',resolve(root,pack.inputs)],{
      encoding:'utf8',maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],
    });
    const expected=records(await readFile(resolve(root,pack.results),'utf8'));
    assert.equal(expected.length,pack.count);
    assert.deepEqual(records(actual),expected,'Gson/JsonOps 输出与固定参考不同：'+pack.inputs);
  }
  process.stdout.write('Gson 2.10.1 / DFU 8.0.16 / Java 21 参考复跑通过：156 + 36 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const source='research/protocol/probes/JavaNumberTextProbe.java';
const inputs='research/protocol/reference/java-number-text-java-1.21.1-inputs.json';
const results='research/protocol/reference/java-number-text-java-1.21.1-results.jsonl';
const sources='research/protocol/reference/java-number-text-java-1.21.1-sources.json';
const artifacts=Object.freeze({
  "research/protocol/probes/JavaNumberTextProbe.java": "0e5290b967bc2afd58b7d9d462cd15623d28339fa7baff743bd2c494685bef10",
  "research/protocol/reference/java-number-text-java-1.21.1-inputs.json": "e1b81140d5e4a8369776de56dab6a3ad44fa58f0a6869e9f06edffb780ce046f",
  "research/protocol/reference/java-number-text-java-1.21.1-results.jsonl": "c9d00f745df747984cf5a2e491a703297d37ff50ac7784bbc03376072bdd9b95",
  "research/protocol/reference/java-number-text-java-1.21.1-sources.json": "d45913cd1adf36c841fc07f929a7d3063ffae61f711fbe23dbf6402ca7b3a6fa"
});
/** @param {string[]} args */
function readArguments(args) {
  /** @type {Record<string,string>} */const values={};
  for(let index=0;index<args.length;index+=2) {
    const name=args[index].slice(2),value=args[index+1];
    if(!args[index].startsWith('--')||!['javac','java'].includes(name)
      ||Object.hasOwn(values,name)||!value||value.startsWith('--')) {
      throw new Error('数值文本复跑需要唯一的 --javac 和 --java 路径。');
    }
    values[name]=resolve(value);
  }
  if(Object.keys(values).length!==2)throw new Error('数值文本复跑缺少编译器或固定 Java 21 路径。');
  return values;
}
/** @param {string} text */
function records(text) {return text.trim().split(/\r?\n/).map(line=>JSON.parse(line));}
try {
  const args=readArguments(process.argv.slice(2));
  for(const [path,expected] of Object.entries(artifacts)) {
    const bytes=await readFile(resolve(root,path));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'数值文本参考摘要不符：'+path);
  }
  const fixed=JSON.parse(await readFile(resolve(root,sources),'utf8'));
  assert.equal(fixed.minecraftVersion,'1.21.1');
  assert.equal(fixed.libraries.length,0);
  assert.match(execFileSync(args.java,['--version'],{encoding:'utf8'}),/^(?:openjdk|java) 21(?:[. ]|$)/,'数值文本参考需要 Java 21。');
  const output=resolve(tmpdir(), 'craftbody-reference/java-number-text-reference-replay');await mkdir(output,{recursive:true});
  execFileSync(args.javac,['-encoding','UTF-8','--release','17','-d',output,resolve(root,source)],{stdio:'pipe'});
  const identity=JSON.parse(execFileSync(args.java,['-cp',output,'craftbody.research.JavaNumberTextProbe','--runtime-identity'],{encoding:'utf8'}));
  assert.deepEqual(identity,fixed.javaRuntime,'数值文本参考的运行时类身份不符。');
  const rows=JSON.parse(await readFile(resolve(root,inputs),'utf8'));
  assert.equal(rows.length,14954);assert.equal(new Set(rows.map((/** @type {{name:string}} */row)=>row.name)).size,14954);
  for(const row of rows) {
    assert.match(row.name,/^[a-z0-9_.-]+$/);
    assert.ok(['byte','short','int','long','float','double'].includes(row.type));
    assert.match(row.value,row.type==='float'?/^[0-9a-f]{8}$/:row.type==='double'?/^[0-9a-f]{16}$/:/^-?[0-9]+$/);
  }
  const values=new Set(rows.map((/** @type {{type:string,value:string}} */row)=>row.type+':'+row.value));
  assert.equal(values.size,14954);
  for(const [type,maxExponent,width,maxFraction,sign,digits] of [
    ['float',254,23,0x7fffffn,0x80000000n,8],['double',2046,52,0xfffffffffffffn,0x8000000000000000n,16],
  ]) {
    for(let exponent=0;exponent<=Number(maxExponent);exponent++)for(const fraction of [0n,1n,BigInt(maxFraction)])for(const polarity of [0n,BigInt(sign)]) {
      const bits=(BigInt(exponent)<<BigInt(width))|fraction|polarity;
      assert.ok(values.has(type+':'+bits.toString(16).padStart(Number(digits),'0')),'数值文本参考缺少指数／尾数／符号覆盖。');
    }
  }
  let floatState=0x6d2b79f5;
  for(let index=0;index<256;index++) {
    floatState^=floatState<<13;floatState^=floatState>>>17;floatState^=floatState<<5;floatState>>>=0;
    const positive=BigInt(floatState&0x7fffffff);
    for(const sign of [0n,0x80000000n])assert.ok(values.has('float:'+(positive|sign).toString(16).padStart(8,'0')),'数值文本参考缺少固定种子 Float 位模式。');
  }
  const mask=0xffffffffffffffffn;let doubleState=0x9e3779b97f4a7c15n;
  for(let index=0;index<256;index++) {
    doubleState^=(doubleState<<13n)&mask;doubleState^=doubleState>>7n;doubleState^=(doubleState<<17n)&mask;doubleState&=mask;
    const positive=doubleState&0x7fffffffffffffffn;
    for(const sign of [0n,0x8000000000000000n])assert.ok(values.has('double:'+(positive|sign).toString(16).padStart(16,'0')),'数值文本参考缺少固定种子 Double 位模式。');
  }
  const actual=records(execFileSync(args.java,['-cp',output,'craftbody.research.JavaNumberTextProbe'],{
    encoding:'utf8',input:rows.map((/** @type {{name:string,type:string,value:string}} */row)=>[row.name,row.type,row.value].join('\t')).join('\n')+'\n',
    maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],
  }));
  const expected=records(await readFile(resolve(root,results),'utf8'));
  assert.equal(expected.length,14954);assert.deepEqual(expected.map(row=>row.name),rows.map((/** @type {{name:string}} */row)=>row.name));
  assert.equal(expected.filter(row=>row.text==='NaN').length,14);
  assert.equal(expected.filter(row=>row.roundTripBitsEqual===false).length,12);
  assert.deepEqual(actual,expected,'Java 21 盒装数值文本与固定参考不同。');
  process.stdout.write('Java 21 盒装数值文本参考复跑通过：14954 个样例。\n');
} catch(error) {
  process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
  process.exitCode=1;
}

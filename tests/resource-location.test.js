import test from 'node:test';
import assert from 'node:assert/strict';
import { parseResourceLocation, resourceLocation, canonicalResourceLocation, ResourceLocationError } from '../src/contracts/resource-location.js';
import { registryResourceLocation } from '../src/adapters/minecraft/configurationRegistry.js';
import { createPlayerAttributes } from '../src/world/playerAttributes.js';

test('共享资源名称按官方namespace/path规则规范化，空path与特殊数据键保持合法',()=>{
  const rows=[['stone','minecraft:stone'],[':stone','minecraft:stone'],['','minecraft:'],[':','minecraft:'],
    ['custom:a/b.c-d_e','custom:a/b.c-d_e'],['__proto__','minecraft:__proto__'],['constructor','minecraft:constructor']];
  for(const [raw,canonical] of rows){assert.equal(parseResourceLocation(raw),canonical);assert.equal(resourceLocation(raw),canonical);assert.equal(registryResourceLocation(raw),canonical);}
});

test('canonical检查接受default namespace展开的长键，拒绝未规范化键及无法来自合法raw的非默认长键',()=>{
  const raw='a'.repeat(32767),canonical=resourceLocation(raw);
  assert.equal(canonicalResourceLocation(canonical),canonical);
  assert.equal(canonicalResourceLocation('minecraft:'),'minecraft:');assert.equal(canonicalResourceLocation('other:'),'other:');
  const other='o:'+ 'a'.repeat(32765);assert.equal(other.length,32767);assert.equal(canonicalResourceLocation(other),other);
  for(const value of [raw,':a','minecraft:A','a:b:c','minecraft:'+ 'a'.repeat(32768),'o:'+ 'a'.repeat(32766),null,{},1]) {
    assert.throws(()=>canonicalResourceLocation(value),ResourceLocationError);
  }
});

test('资源名称raw上限32767独立于补namespace后的canonical长度，属性及注册入口行为一致',t=>{
  const raw='a'.repeat(32767),canonical='minecraft:'+raw,state=createPlayerAttributes();t.after(()=>{state.dispose();});
  assert.equal(canonical.length,32777);assert.equal(resourceLocation(raw),canonical);assert.equal(registryResourceLocation(raw),canonical);
  state.apply({sequence:1,properties:[{key:0,value:0,modifiers:[{uuid:raw,amount:0,operation:0}]}]});
  assert.equal(state.read(0).modifiers[0].id,canonical);
  for(const value of ['a'.repeat(32768),'Minecraft:a','minecraft:A','a:b:c','a b','界','a💧',null,undefined,1,{},[]]) {
    assert.throws(()=>resourceLocation(value),ResourceLocationError);
    assert.throws(()=>registryResourceLocation(value),/** @param {any} error */error=>error.code==='invalidResourceLocation');
    assert.throws(()=>state.apply({sequence:2,properties:[{key:0,value:0,modifiers:[{uuid:value,amount:0,operation:0}]}]}),
      /** @param {any} error */error=>error.code==='invalidModifierId');
  }
  assert.equal(state.snapshot().lastSequence,1);assert.equal(state.read(0).modifiers[0].id,canonical);
});

test('ResourceLocation CODEC词法入口接受65535字节名称，长度预算由领域持有',()=>{
  const path='a'.repeat(65535),namespace='n'.repeat(65535);
  for(const [raw,canonical] of [
    [path,'minecraft:'+path],[':'+path,'minecraft:'+path],
    ['custom:'+path,'custom:'+path],[namespace+':',namespace+':'],
    ['a'.repeat(65536),'minecraft:'+'a'.repeat(65536)],
  ]) {
    assert.equal(parseResourceLocation(raw),canonical);
    assert.throws(()=>resourceLocation(raw),{name:'ResourceLocationError',message:'资源名称需要有界字符串。'});
    assert.throws(()=>canonicalResourceLocation(canonical),{name:'ResourceLocationError',message:'规范资源键需要有界字符串。'});
  }
  assert.equal(Buffer.byteLength(path,'utf8'),65535);
  assert.throws(()=>parseResourceLocation(path.slice(1)+'A'),
    {name:'ResourceLocationError',message:'资源名称包含无效命名空间或路径。'});
});

test('共享词法规则拒绝非法namespace、路径字符与多个分隔符',()=>{
  for(const value of ['Minecraft:a','minecraft:A','n/a:stone','a:b:c','a b','界','a💧',
    'a\n','a\r','a\0','a\u2028','a\u2029','a\ud800']) {
    for(const parse of [parseResourceLocation,resourceLocation]) {
      assert.throws(()=>parse(value),{name:'ResourceLocationError',message:'资源名称包含无效命名空间或路径。'});
    }
  }
  for(const value of ['a\n:stone','a:b:c','minecraft:a\n','minecraft:\ud800']) {
    assert.throws(()=>canonicalResourceLocation(value),
      {name:'ResourceLocationError',message:'规范资源键不能由合法原始名称生成。'});
  }
});

test('全部资源名称入口只接受原始字符串，Proxy、boxed及访问器均不执行',()=>{
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取或转换');};
  const boxed=new String('stone');
  Object.defineProperty(boxed,Symbol.toPrimitive,{value:trap});
  const proxy=new Proxy(boxed,{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable({},{});revoked.revoke();
  const getter=Object.defineProperty({},'length',{get:trap});
  const convertible={toString:trap,valueOf:trap};
  for(const value of [boxed,proxy,revoked.proxy,getter,convertible,undefined,null,1,1n,Symbol('stone'),[],()=>{}]) {
    for(const parse of [parseResourceLocation,resourceLocation,canonicalResourceLocation]) {
      assert.throws(()=>parse(value),ResourceLocationError);
    }
  }
  assert.equal(calls,0);
});

test('新增词法入口保持网络raw与canonical的旧边界和错误语义',()=>{
  const raw='a'.repeat(32767),canonical='minecraft:'+raw;
  assert.equal(resourceLocation(raw),canonical);assert.equal(canonical.length,32777);
  assert.equal(parseResourceLocation(canonical),canonical);
  assert.equal(canonicalResourceLocation(canonical),canonical);
  assert.throws(()=>resourceLocation(canonical),
    {name:'ResourceLocationError',message:'资源名称需要有界字符串。'});
  const other='o:'+'a'.repeat(32765);
  assert.equal(canonicalResourceLocation(other),other);assert.equal(resourceLocation(other),other);
  assert.throws(()=>canonicalResourceLocation(other+'a'),
    {name:'ResourceLocationError',message:'规范资源键不能由合法原始名称生成。'});
  assert.throws(()=>canonicalResourceLocation('minecraft:'+'a'.repeat(32768)),
    {name:'ResourceLocationError',message:'规范资源键需要有界字符串。'});
  assert.equal(canonicalResourceLocation('minecraft:'+'a'.repeat(32758)).length,32768);
});

test('资源名称逐字符拒绝namespace或path的末尾换行，不能在终止符前匹配成功',()=>{
  for(const ending of ['\n','\r','\r\n','\u2028','\u2029']) {
    for(const value of ['stone'+ending,'minecraft:stone'+ending,'minecraft'+ending+':stone']) {
      assert.throws(()=>parseResourceLocation(value),ResourceLocationError);
      assert.throws(()=>resourceLocation(value),ResourceLocationError);
    }
    for(const value of ['minecraft:stone'+ending,'minecraft'+ending+':stone']) {
      assert.throws(()=>canonicalResourceLocation(value),ResourceLocationError);
    }
  }
});

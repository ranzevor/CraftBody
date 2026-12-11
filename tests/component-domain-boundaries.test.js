import test from 'node:test';
import assert from 'node:assert/strict';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentDomain,requireComponentDomain,componentDomainCollapsedText } from '../src/adapters/minecraft/componentDomain.js';
import { ItemDefaultProjectionPortError } from '../src/adapters/minecraft/itemMaxStackProjection.js';
import { componentStyleEmpty } from '../src/adapters/minecraft/componentStyle.js';
import { compileComponentEntitySelector } from '../src/adapters/minecraft/componentEntitySelector.js';
import { compileComponentNbtPath } from '../src/adapters/minecraft/componentNbtPath.js';
import { compileComponentBlockCoordinates } from '../src/adapters/minecraft/componentBlockCoordinates.js';

/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function ops(text,budget){return createComponentDomainOps('json',parseComponentJson(text,budget),budget);}
/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function decode(text,budget){const source=ops(text,budget);return decodeComponentDomain(source,source.root);}
/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function outcome(text,budget){
  const source=ops(text,budget);
  /** @type {unknown} */let partial;
  let mapped=false;
  try{return {status:'success',value:decodeComponentDomain(source,source.root)};}
  catch(error){
    if(!isComponentCodecDataError(error))throw error;
    /** @type {unknown} */let mappedError;
    try{source.control.map(()=>{throw error;},value=>{mapped=true;partial=value;return value;});}
    catch(caught){if(!isComponentCodecDataError(caught))throw caught;mappedError=caught;}
    assert.ok(mappedError);return {status:'dataError',partial,mapped,message:/** @type {Error} */(mappedError).message};
  }
}

test('根列表复制首项内容及Style并保留原siblings，false与空字符串仍阻止参数折叠',()=>{
  const budget=createComponentDecodeBudget(),value=decode('[{"text":"first","bold":false,"extra":["old"]},"second"]',budget);
  assert.equal(value.contents.type,'text');if(value.contents.type==='text')assert.equal(value.contents.text,'first');
  assert.equal(value.style.bold,false);assert.deepEqual(value.siblings.map(child=>child.contents),[{type:'text',text:'old'},{type:'text',text:'second'}]);
  assert.equal(componentDomainCollapsedText(value,budget),null);
  assert.equal(componentDomainCollapsedText(decode('""',budget),budget),'');
  for(const raw of ['{"text":"","bold":false}','{"text":"","insertion":""}','{"text":"","font":"default"}'])
    assert.equal(componentDomainCollapsedText(decode(raw,budget),budget),null);
  const parent=decode('{"translate":"k","with":[{"text":"x"},{"text":"","bold":false},1,true]}',budget);
  assert.equal(parent.contents.type,'translatable');
  if(parent.contents.type==='translatable')assert.deepEqual(parent.contents.with.slice(0,1),[{type:'string',value:'x'}]);
});

test('typed不回退、fuzzy忽略各失败partial，内容/extra/Style的反序错误保持独立',()=>{
  const budget=createComponentDecodeBudget();
  assert.equal(decode('{"translate":"k","with":[{}],"keybind":"next"}',budget).contents.type,'keybind');
  const failed=outcome('{"type":"translatable","translate":"k","with":[{}],"keybind":"next"}',budget);
  assert.equal(failed.status,'dataError');assert.equal(failed.mapped,true);
  const partial=/** @type {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} */(failed.partial);
  assert.equal(partial.contents.type,'translatable');
  if(partial.contents.type==='translatable')assert.deepEqual(partial.contents.with,[]);
  const many=outcome('{"type":"text","text":1,"extra":[true],"color":"RED","font":"Upper:Bad"}',budget);
  assert.equal(many.status,'dataError');assert.equal(many.mapped,false);
  assert.ok(many.message?.startsWith('Failed to parse either. First: '));
  const stylePosition=many.message?.lastIndexOf('Style font 的资源名称无效。')??-1;
  const colorPosition=many.message?.lastIndexOf('颜色名称无效。')??-1;
  const listPosition=many.message?.lastIndexOf('组件列表需要至少一项。')??-1;
  assert.ok(stylePosition>=0&&colorPosition>stylePosition&&listPosition>colorPosition);
});

test('完整构造保存六类内容和实际表达式，原前缀解析不添加完整消费要求',()=>{
  const budget=createComponentDecodeBudget();
  const score=decode('{"type":"score","score":{"name":"@e[type=player] tail","objective":"o"}}',budget);
  assert.equal(score.contents.type,'score');if(score.contents.type==='score')assert.deepEqual(score.contents.compiledSelector,compileComponentEntitySelector('@e[type=player] tail',createComponentDecodeBudget()).compiled);
  const nbt=decode('{"type":"nbt","nbt":"a.b trailing","block":"^1 ^2 ^3 trailing","separator":{"text":"sep"},"interpret":true}',budget);
  assert.equal(nbt.contents.type,'nbt');
  if(nbt.contents.type==='nbt'){
    assert.deepEqual(nbt.contents.compiledPath,compileComponentNbtPath('a.b trailing',createComponentDecodeBudget()).compiled);
    assert.equal(nbt.contents.source.type,'block');
    if(nbt.contents.source.type==='block')assert.deepEqual(nbt.contents.source.compiledCoordinates,compileComponentBlockCoordinates('^1 ^2 ^3 trailing',createComponentDecodeBudget()).compiled);
    assert.equal(nbt.contents.separator?.contents.type,'text');
  }
});

test('解码512层保持原累计预算，额外一层硬拒绝，异常后scope归零',()=>{
  const budget=createComponentDecodeBudget(),source='['.repeat(511)+'"x"'+']'.repeat(511);
  assert.equal(decode(source,budget).contents.type,'text');assert.equal(budget.usage().peakDepth,512);assert.equal(budget.usage().depth,0);
  const other=createComponentDecodeBudget();
  assert.throws(()=>decode('['.repeat(512)+'"x"'+']'.repeat(512),other),ComponentDecodeBudgetError);assert.equal(other.usage().depth,0);
});

test('领域值、Ops和来源私有隔离，复制、跨预算及代理不读取外来字段',()=>{
  const budget=createComponentDecodeBudget(),other=createComponentDecodeBudget(),value=decode('"x"',budget);
  assert.equal(requireComponentDomain(value,budget),value);assert.equal(value.style,componentStyleEmpty(budget));
  let calls=0;const trap=()=>{calls++;throw Error('trap');};
  const getter=Object.defineProperty({},'contents',{get:trap}),revoked=Proxy.revocable(value,{});revoked.revoke();
  for(const fake of [{...value},getter,new Proxy(value,{get:trap,getPrototypeOf:trap}),revoked.proxy]){
    assert.throws(()=>requireComponentDomain(fake,budget),TypeError);assert.throws(()=>componentDomainCollapsedText(fake,budget),TypeError);
  }
  assert.throws(()=>requireComponentDomain(value,other),TypeError);
  const local=ops('"local"',budget),foreign=ops('"foreign"',other);
  assert.throws(()=>decodeComponentDomain(local,foreign.root),error=>!isComponentCodecDataError(error));
  assert.throws(()=>decodeComponentDomain({...local},local.root),TypeError);
  assert.equal(budget.usage().depth,0);assert.equal(calls,0);
});

test('真实ItemStack缺端口、JAVA转换与构造硬异常不被宽松字段或内容回退吞掉',()=>{
  for(const text of ['{"text":"x","hoverEvent":{"action":"show_item","contents":{"id":"dirt"}}}','{"translate":"k","with":[{"text":"x","hidden":null}],"keybind":"next"}',
    '{"type":"nbt","nbt":"[","entity":"@s"}','{"type":"selector","selector":"@s","separator":{"text":"x","hoverEvent":{"action":"show_item","contents":{"id":"dirt"}}}}']){
    const budget=createComponentDecodeBudget(),source=ops(text,budget);let fallback=0;
    assert.throws(()=>source.control.withAlternative(()=>decodeComponentDomain(source,source.root),()=>{fallback++;return 1;}),error=>!isComponentCodecDataError(error));
    assert.equal(fallback,0);assert.equal(budget.usage().depth,0);
  }
  const budget=createComponentDecodeBudget();
  assert.throws(()=>decode('{"text":"x","hoverEvent":{"action":"show_item","contents":{"id":"dirt"}}}',budget),ItemDefaultProjectionPortError);
});

test('生成及部分结果守住节点/文本/工作量的精确额度，失败不返还预算',()=>{
  for(const text of ['"x"','["a",{"text":"b","bold":false}]','{"translate":"k","with":[1,true,{"text":"s","bold":false}]}',
    '{"type":"nbt","nbt":"a.b","storage":"custom:source","separator":"sep"}','{"text":"a","color":"RED","extra":["b",true]}']){
    const baseline=createComponentDecodeBudget(),expected=outcome(text,baseline),used=baseline.usage();
    for(const [key,amount] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([['maxNodes',used.nodes],['maxTextBytes',used.textBytes],['maxSteps',used.steps]])){
      assert.deepEqual(outcome(text,createComponentDecodeBudget({[key]:amount})),expected);
      const less=createComponentDecodeBudget({[key]:amount-1});assert.throws(()=>outcome(text,less),ComponentDecodeBudgetError);assert.equal(less.usage().depth,0);
    }
  }
  const budget=createComponentDecodeBudget();outcome('{"text":"a","color":"RED"}',budget);const once=budget.usage();
  outcome('{"text":"a","color":"RED"}',budget);assert.ok(budget.usage().nodes>once.nodes);assert.ok(budget.usage().steps>once.steps);assert.equal(budget.usage().depth,0);
});

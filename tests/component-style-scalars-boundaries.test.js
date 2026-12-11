import test from 'node:test';
import assert from 'node:assert/strict';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps,requireComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentTextColorRgb,decodeComponentTextColor,serializeComponentTextColor,decodeComponentClickEvent } from '../src/adapters/minecraft/componentStyleScalars.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ComponentNbtOpsError } from '../src/adapters/minecraft/componentNbtOps.js';

/** @param {string} text @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
function json(text,limits) {
  const budget=createComponentDecodeBudget(limits),root=parseComponentJson(text,budget);
  return createComponentDomainOps('json',root,budget);
}
/** @param {unknown} tag @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
function nbt(tag,limits) {return createComponentDomainOps('nbt',tag,createComponentDecodeBudget(limits));}

test('命名色与同RGB的数字色保持颜色身份和官方序列化差异',()=>{
  const named=json('"red"'),hex=json('"#FF5555"');
  const left=decodeComponentTextColor(named,named.root),right=decodeComponentTextColor(hex,hex.root);
  assert.deepEqual(left,{value:0xff5555,name:'red'});assert.deepEqual(right,{value:0xff5555,name:null});
  assert.equal(serializeComponentTextColor(left,named.budget),'red');
  assert.equal(serializeComponentTextColor(right,hex.budget),'#FF5555');assert.ok(Object.isFrozen(left));
  for(const [text,value,encoded] of /** @type {[string,number,string][]} */([
    ['#+1',1,'#000001'],['#-0',0,'#000000'],['#000000000000000001',1,'#000001'],
    ['#ＦＦ００aa',0xff00aa,'#FF00AA'],['#١٢٣',0x123,'#000123'],
  ])) {
    const ops=json(JSON.stringify(text)),color=decodeComponentTextColor(ops,ops.root);
    assert.equal(color.value,value);assert.equal(color.name,null);assert.equal(serializeComponentTextColor(color,ops.budget),encoded);
  }
  const budget=createComponentDecodeBudget();
  assert.deepEqual(createComponentTextColorRgb(-1,budget),{value:0xffffff,name:null});
  assert.deepEqual(createComponentTextColorRgb(-2147483648,budget),{value:0,name:null});
  assert.equal(serializeComponentTextColor(createComponentTextColorRgb(0x12345678,budget),budget),'#345678');
  for(const value of [1.5,NaN,Infinity,2147483648,-2147483649,'1'])assert.throws(
    ()=>createComponentTextColorRgb(/** @type {any} */(value),budget),TypeError);
  for(const value of ['reset','RED','Red','dark-blue','#-1','#1000000','#80000000','#','#0x1','#１２🚀']) {
    const ops=json(JSON.stringify(value));assert.throws(()=>decodeComponentTextColor(ops,ops.root),isComponentCodecDataError);
  }
});

test('点击动作保持原value，类型与allowedFromServer准入不执行URL、命令或页码',()=>{
  for(const action of ['open_url','run_command','suggest_command','change_page','copy_to_clipboard']) {
    for(const value of ['','not a url','/give @s diamond','\ud800🚀\udc00']) {
      const ops=json(JSON.stringify({action,value,ignored:123})),event=decodeComponentClickEvent(ops,ops.root);
      assert.deepEqual(event,{action,value});assert.ok(Object.isFrozen(event));
    }
  }
  for(const value of [{action:'open_file',value:'a'},{action:'unknown',value:'a'},{action:0,value:'a'},
    {action:'open_url',value:123},{action:'open_url',value:null},{value:'a'},{action:'open_url'}]) {
    const ops=json(JSON.stringify(value));assert.throws(()=>decodeComponentClickEvent(ops,ops.root),isComponentCodecDataError);
  }
  const invalid=json('{"action":"open_file"}');
  assert.throws(()=>decodeComponentClickEvent(invalid,invalid.root),error=>{
    assert.ok(isComponentCodecDataError(error));assert.equal(/** @type {Error} */(error).message,
      '组件 CODEC 缺少必需字段。; 点击动作不允许从组件输入。');return true;
  });
});

test('JSON与NBT保留各自Boolean/数值/缺失语义，颜色与点击共享当前来源',()=>{
  for(const tag of [{type:'byte',value:1},{type:'int',value:256},{type:'long',value:256n},
    {type:'float',value:1.5},{type:'double',value:0}]) {
    const ops=nbt(tag);assert.equal(ops.readBoolean(ops.root),tag.value===1||tag.value===1.5);
    assert.throws(()=>decodeComponentTextColor(ops,ops.root),isComponentCodecDataError);
  }
  const bool=json('true');assert.equal(bool.readBoolean(bool.root),true);
  const integer=json('1');assert.throws(()=>integer.readBoolean(integer.root),isComponentCodecDataError);
  const numeric=nbt({type:'long',value:0x100000001n});
  const rawNumber=numeric.readNumber(numeric.root);assert.ok('type' in rawNumber);
  assert.equal(rawNumber.type,'long');assert.equal(numeric.numberToByte(numeric.root),1);
  assert.equal(numeric.numberToShort(numeric.root),1);assert.equal(numeric.numberToInt(numeric.root),1);
  assert.equal(numeric.numberToLong(numeric.root),0x100000001n);assert.equal(numeric.numberToFloat(numeric.root),Math.fround(Number(0x100000001n)));
  assert.equal(numeric.numberToDouble(numeric.root),Number(0x100000001n));
  assert.equal(numeric.convertToJava(numeric.root).type,'long');
  const generated=numeric.createList([numeric.root]);assert.equal(numeric.readList(generated).length,1);
  const sourceList=json('[1,null]'),list=sourceList.readList(sourceList.root),remainder=sourceList.createList(list);
  assert.equal(sourceList.readList(remainder)[1],null);
  const color=nbt({type:'string',value:'#aa'});assert.equal(decodeComponentTextColor(color,color.root).value,0xaa);
  const event=nbt({type:'compound',value:{action:{type:'string',value:'run_command'},value:{type:'string',value:''}}});
  assert.deepEqual(decodeComponentClickEvent(event,event.root),{action:'run_command',value:''});
  const fields=json('{"a":null,"b":false,"c":""}');
  assert.equal(fields.readField(fields.root,'a'),undefined);assert.equal(fields.readBoolean(fields.readField(fields.root,'b')),false);
  assert.equal(fields.readString(fields.readField(fields.root,'c')),'');
});

test('领域Ops及颜色签发拒绝外来对象、跨预算、访问器和Proxy',()=>{
  const ops=json('"red"'),color=decodeComponentTextColor(ops,ops.root);assert.equal(requireComponentDomainOps(ops),ops);
  let accesses=0;
  const fake=Object.defineProperty({},'readString',{get(){accesses++;return ()=> 'red';}});
  const proxy=Proxy.revocable(ops,{});proxy.revoke();
  for(const foreign of [fake,proxy.proxy,{...ops},null]) {
    assert.throws(()=>requireComponentDomainOps(foreign),TypeError);
    assert.throws(()=>decodeComponentTextColor(foreign,ops.root),TypeError);
    assert.throws(()=>decodeComponentClickEvent(foreign,ops.root),TypeError);
  }
  const fakeColor=Object.defineProperty({},'value',{get(){accesses++;return 0xff5555;}});
  const colorProxy=Proxy.revocable(color,{});colorProxy.revoke();
  for(const value of [{...color},fakeColor,new Proxy(color,{get(){accesses++;throw Error('getter');}}),colorProxy.proxy]) {
    assert.throws(()=>serializeComponentTextColor(value,ops.budget),TypeError);
  }
  assert.throws(()=>serializeComponentTextColor(color,createComponentDecodeBudget()),TypeError);
  const other=json('"blue"');
  const hard=/** @param {unknown} error */error=>error instanceof Error&&!isComponentCodecDataError(error);
  assert.throws(()=>decodeComponentTextColor(other,ops.root),hard);
  const click=json('{"action":"open_url","value":"x"}'),foreign=json('{"action":"open_url","value":"y"}');
  assert.throws(()=>decodeComponentClickEvent(click,foreign.root),hard);
  const rawTag={type:'compound',value:{action:{type:'string',value:'open_url'},value:{type:'string',value:'x'}}};
  const nbtOps=nbt(rawTag);assert.throws(()=>decodeComponentClickEvent(nbtOps,rawTag),hard);
  const source={toString(){accesses++;return 'red';}};
  assert.throws(()=>createComponentDomainOps('json',source,ops.budget));
  assert.throws(()=>createComponentDomainOps(/** @type {any} */(source),ops.root,ops.budget),TypeError);
  assert.equal(accesses,0);
});

test('颜色UTF8词素、记录、点击字段及失败按同预算累计并守住精确额度',()=>{
  for(const [input,read] of /** @type {[string,typeof decodeComponentTextColor|typeof decodeComponentClickEvent][]} */([
    ['"red"',decodeComponentTextColor],['"#ＦＦ００aa"',decodeComponentTextColor],
    ['{"action":"open_url","value":"x"}',decodeComponentClickEvent],
  ])) {
    const base=json(input);read(base,base.root);const usage=base.budget.usage();
    for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      const exact=json(input,{[key]:limit});assert.ok(Object.isFrozen(read(exact,exact.root)));
      assert.throws(()=>{const less=json(input,{[key]:limit-1});read(less,less.root);},ComponentDecodeBudgetError);
    }
  }
  const ops=json('"#ＦＦ"'),before=ops.budget.usage();decodeComponentTextColor(ops,ops.root);
  assert.equal(ops.budget.usage().textBytes-before.textBytes,6+9);
  for(const [input,read] of /** @type {[string,typeof decodeComponentTextColor|typeof decodeComponentClickEvent][]} */([
    ['"RESET"',decodeComponentTextColor],['"#gg"',decodeComponentTextColor],['"#1000000"',decodeComponentTextColor],
    ['{"action":"open_file","value":42}',decodeComponentClickEvent],
    ['{"action":0,"value":{}}',decodeComponentClickEvent],['{}',decodeComponentClickEvent],
  ])) {
    const base=json(input);assert.throws(()=>read(base,base.root),isComponentCodecDataError);const usage=base.budget.usage();
    for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      const exact=json(input,{[key]:limit});assert.throws(()=>read(exact,exact.root),isComponentCodecDataError);
      assert.throws(()=>{const less=json(input,{[key]:limit-1});read(less,less.root);},ComponentDecodeBudgetError);
    }
  }
  const invalid=json('"RESET"');assert.throws(()=>decodeComponentTextColor(invalid,invalid.root),isComponentCodecDataError);
  const once=invalid.budget.usage();assert.throws(()=>decodeComponentTextColor(invalid,invalid.root),isComponentCodecDataError);
  assert.ok(invalid.budget.usage().nodes>once.nodes);assert.ok(invalid.budget.usage().steps>once.steps);
});

test('颜色序列化自身计费保持同预算精确额度，名称复用与新hex文本分别验证',()=>{
  const named=json('"red"'),color=decodeComponentTextColor(named,named.root),before=named.budget.usage();
  assert.equal(serializeComponentTextColor(color,named.budget),'red');
  const after=named.budget.usage();
  assert.equal(after.nodes-before.nodes,0);assert.equal(after.textBytes-before.textBytes,0);assert.equal(after.steps-before.steps,2);
  const namedExact=json('"red"',{maxSteps:after.steps}),namedValue=decodeComponentTextColor(namedExact,namedExact.root);
  assert.equal(serializeComponentTextColor(namedValue,namedExact.budget),'red');
  const namedLess=json('"red"',{maxSteps:after.steps-1}),namedLessValue=decodeComponentTextColor(namedLess,namedLess.root);
  assert.throws(()=>serializeComponentTextColor(namedLessValue,namedLess.budget),ComponentDecodeBudgetError);
  const budget=createComponentDecodeBudget(),rgb=createComponentTextColorRgb(-1,budget),rgbBefore=budget.usage();
  assert.equal(serializeComponentTextColor(rgb,budget),'#FFFFFF');const usage=budget.usage();
  assert.equal(usage.nodes-rgbBefore.nodes,1);assert.equal(usage.textBytes-rgbBefore.textBytes,7);
  assert.equal(usage.steps-rgbBefore.steps,17);
  for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
    ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
  ])) {
    const exact=createComponentDecodeBudget({[key]:limit}),exactValue=createComponentTextColorRgb(-1,exact);
    assert.equal(serializeComponentTextColor(exactValue,exact),'#FFFFFF');
    const less=createComponentDecodeBudget({[key]:limit-1}),lessValue=createComponentTextColorRgb(-1,less);
    assert.throws(()=>serializeComponentTextColor(lessValue,less),ComponentDecodeBudgetError);
  }
});

test('领域NBT快照与读取组合保留预算和结构硬错误，访问器不执行',()=>{
  for(const [limits,code] of /** @type {[Parameters<typeof createComponentDecodeBudget>[0],string][]} */([
    [{maxNodes:0},'nbtNodeLimit'],[{maxTextBytes:2},'nbtTextLimit'],[{maxSteps:0},'componentStepLimit'],
  ])) {
    assert.throws(()=>createComponentDomainOps('nbt',{type:'string',value:'red'},createComponentDecodeBudget(limits)),
      error=>(error instanceof ComponentDecodeBudgetError||error instanceof ComponentNbtOpsError)&&error.code===code&&!isComponentCodecDataError(error));
  }
  let accesses=0;
  const accessor=Object.defineProperty({type:'string'},'value',{get(){accesses++;return 'red';}});
  const hard=/** @param {unknown} error */error=>error instanceof Error&&!isComponentCodecDataError(error);
  assert.throws(()=>createComponentDomainOps('nbt',accessor,createComponentDecodeBudget()),hard);
  const tag={type:'compound',value:{action:{type:'string',value:'open_url'},value:{type:'string',value:'x'}}};
  const ops=nbt(tag);tag.value.value.value='changed';
  assert.deepEqual(decodeComponentClickEvent(ops,ops.root),{action:'open_url',value:'x'});
  for(const foreign of [tag,accessor,new Proxy(tag,{get(){accesses++;throw Error('getter');}})]) {
    assert.throws(()=>decodeComponentClickEvent(ops,foreign),hard);
  }
  assert.equal(accesses,0);
});

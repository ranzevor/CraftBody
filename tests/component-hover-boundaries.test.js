import {ItemDefaultProjectionPortError} from '../src/adapters/minecraft/itemMaxStackProjection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson,ComponentJsonSyntaxError } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { decodeFlatComponentDomain } from '../src/adapters/minecraft/componentFlat.js';
import { decodeComponentStyle,componentStyleEmpty,applyComponentStyleTo } from '../src/adapters/minecraft/componentStyle.js';
import { decodeComponentHoverEvent,requireComponentHoverEvent,requireComponentHoverEntity,ComponentHoverPortError } from '../src/adapters/minecraft/componentHover.js';
import { createComponentCodecControl,isComponentCodecDataError,ComponentCodecNullError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ComponentExpressionBoundsError } from '../src/adapters/minecraft/componentExpressionCursor.js';
import { ComponentJsonNumberError,ComponentJavaConversionError } from '../src/adapters/minecraft/componentJsonOps.js';
import { loadComponentLanguage } from '../src/adapters/minecraft/componentLanguage.js';
import { createComponentTextContext } from '../src/adapters/minecraft/componentText.js';

/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function ops(text,budget){return createComponentDomainOps('json',parseComponentJson(text,budget),budget);}
function context(){return createComponentTextContext(loadComponentLanguage('{}',createComponentDecodeBudget()));}
/** @param {string} name @param {string} [type] @param {string} [id] */
function legacy(name,type='player',id='0-0-0-0-0'){return '{name:'+JSON.stringify(name)+',type:'+JSON.stringify(type)+',id:'+JSON.stringify(id)+'}';}
/** @param {unknown} value @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function outcome(value,budget){
  const source=ops(JSON.stringify(value),budget);
  /** @type {unknown} */let error,partial;let mapped=false;
  try{return {status:'success',value:decodeComponentHoverEvent(source,source.root,context())};}
  catch(caught){
    if(!isComponentCodecDataError(caught))throw caught;
    try{source.control.map(()=>{throw caught;},entry=>{mapped=true;partial=entry;return entry;});}catch(mappedError){if(!isComponentCodecDataError(mappedError))throw mappedError;error=mappedError;}
    assert.ok(isComponentCodecDataError(error));return {status:'dataError',mapped,partial,message:/** @type {Error} */(error).message};
  }
}

test('现代partial只在旧格式完整失败时保留，现代完整成功不访问旧文本供应者',()=>{
  const budget=createComponentDecodeBudget(),value={action:'show_entity',contents:{type:'player',id:[0,0,0,0,1],name:'modern'}};
  const partial=outcome(value,budget);assert.equal(partial.status,'dataError');assert.equal(partial.mapped,true);
  const kept=requireComponentHoverEvent(partial.partial,budget);assert.equal(kept.action,'show_entity');
  if(kept.action==='show_entity'){assert.equal(kept.value.id,'00000000-0000-0000-0000-000000000000');assert.equal(kept.value.name?.contents.type,'text');}
  const fallback=outcome({...value,value:legacy('"legacy"','unknown:entity')},createComponentDecodeBudget());
  assert.equal(fallback.status,'success');const entity=/** @type {import('../src/adapters/minecraft/componentHover.js').ComponentHoverEvent} */(fallback.value);
  if(entity.action==='show_entity'){assert.equal(entity.value.type,'minecraft:pig');assert.deepEqual(entity.value.name?.contents,{type:'text',text:'legacy'});}
  let calls=0;
  const ctx=createComponentTextContext(loadComponentLanguage('{}',createComponentDecodeBudget()),()=>{calls++;throw new Error('unused');});
  const source=ops(JSON.stringify({action:'show_text',contents:'modern',value:{keybind:'payload'}}),budget);
  assert.equal(decodeComponentHoverEvent(source,source.root,ctx).action,'show_text');assert.equal(calls,0);
});

test('旧式name数据失败仍读取类型及UUID，名称JSON或真实Java硬异常先于后继字段',()=>{
  for(const [name,type,id,expected] of [
    ['{}','Upper:Bad','bad','类型名称无效'],['{}','player','bad','UUID 无效'],
    ['{"type":"text","text":"n","bold":2}','Upper:Bad','bad','类型名称无效'],
    ['{','Upper:Bad','bad','名称 JSON 无效'],['{"translate":"k","with":[{"hidden":null}]}','Upper:Bad','bad','名称包含 Java null'],
    ['{"translate":"k","with":[1e99999999999]}','Upper:Bad','bad','名称数值无法转换'],
    ['{"type":"nbt","nbt":"[","entity":"@s"}','Upper:Bad','bad','名称表达式超出范围'],
  ]){
    const result=outcome({action:'show_entity',value:legacy(name,type,id)},createComponentDecodeBudget());
    assert.equal(result.status,'dataError');assert.equal(result.mapped,false);assert.ok(result.message?.includes(expected));
  }
});

test('供应者异常按调用来源硬传播，签发Java异常、伪原型与可变javaClass均不能触发旧式回退',()=>{
  for(const failure of [
    new ComponentExpressionBoundsError(1,1),new ComponentJsonNumberError('scaleOutOfRange'),new ComponentJavaConversionError(),
    new ComponentCodecNullError(),new ComponentJsonSyntaxError('expectedValue',0),
    Object.assign(new Error('provider'),{javaClass:'java.lang.NumberFormatException'}),
    Object.setPrototypeOf(new Error('spoof'),ComponentExpressionBoundsError.prototype),
  ]){
    const budget=createComponentDecodeBudget(),source=ops('{"action":"show_entity","value":{"keybind":"payload"}}',budget);
    const ctx=createComponentTextContext(loadComponentLanguage('{}',createComponentDecodeBudget()),()=>()=>{throw failure;});
    let later=0;
    assert.throws(()=>source.control.withAlternative(()=>decodeComponentHoverEvent(source,source.root,ctx),()=>{later++;return 0;}),error=>{
      assert.equal(isComponentCodecDataError(error),false);return error===failure||/** @type {Error} */(error).cause===failure;
    });
    assert.equal(later,0);assert.equal(budget.usage().depth,0);
  }
});

test('实际ItemStack与文本上下文缺口硬拒绝；无效Hover仍返回真实数据失败',()=>{
  for(const [value,Expected] of /** @type {const} */([[{action:'show_item',contents:{id:'dirt'}},ItemDefaultProjectionPortError],[{action:'show_item',value:'stone'},ComponentHoverPortError],[{action:'show_entity',value:legacy('"n"')},ComponentHoverPortError]])){
    const budget=createComponentDecodeBudget(),source=ops(JSON.stringify(value),budget);let fallbacks=0;
    assert.throws(()=>source.control.withAlternative(()=>decodeComponentHoverEvent(source,source.root),()=>{fallbacks++;return 0;}),Expected);
    assert.equal(fallbacks,0);assert.equal(budget.usage().depth,0);
  }
  const budget=createComponentDecodeBudget(),source=ops('{"action":"show_text","value":{"keybind":"key"}}',budget);
  const text=decodeComponentHoverEvent(source,source.root);assert.equal(text.action,'show_text');
  const invalid=ops('{"hoverEvent":{}}',budget);assert.throws(()=>decodeComponentStyle(invalid,invalid.root),isComponentCodecDataError);
  assert.equal(outcome({action:'invalid',contents:{}},budget).status,'dataError');
});

test('Hover及实体私有签发在读取前拒绝跨预算、复制、代理和getter；Style继承保留原Hover引用',()=>{
  const budget=createComponentDecodeBudget(),other=createComponentDecodeBudget(),source=ops('{"action":"show_entity","contents":{"type":"player","id":"0-0-0-0-0","name":"n"}}',budget);
  const value=decodeComponentHoverEvent(source,source.root),entity=value.value;let calls=0;const trap=()=>{calls++;throw Error('trap');};
  for(const [item,requireValue] of /** @type {[object,(value:unknown,budget:unknown)=>unknown][]} */([[value,requireComponentHoverEvent],[entity,requireComponentHoverEntity]])){
    const revoked=Proxy.revocable(item,{});revoked.revoke();
    for(const fake of [{...item},Object.defineProperty({},'value',{get:trap}),new Proxy(item,{get:trap,getPrototypeOf:trap}),revoked.proxy]){
      assert.throws(()=>requireValue(fake,budget),TypeError);
    }
    assert.throws(()=>requireValue(item,other),TypeError);assert.equal(requireValue(item,budget),item);
  }
  const parentOps=ops('{"bold":true,"hoverEvent":{"action":"show_text","contents":"parent"}}',budget);
  const childOps=ops('{"italic":false,"hoverEvent":{"action":"show_text","contents":"child"}}',budget);
  const parent=decodeComponentStyle(parentOps,parentOps.root),child=decodeComponentStyle(childOps,childOps.root);
  assert.equal(applyComponentStyleTo(componentStyleEmpty(budget),parent,budget),parent);
  assert.equal(applyComponentStyleTo(child,parent,budget).hoverEvent,child.hoverEvent);
  const plainOps=ops('{"bold":false}',budget),plain=decodeComponentStyle(plainOps,plainOps.root);
  assert.equal(applyComponentStyleTo(plain,parent,budget).hoverEvent,parent.hoverEvent);assert.equal(calls,0);
});

test('所有递归入口拒绝伪文本上下文与外来来源，实际512层含Hover成功且异常后scope归零',()=>{
  const budget=createComponentDecodeBudget(),source=ops('{"text":"x","hoverEvent":{"action":"show_text","contents":"tip"}}',budget);
  let calls=0;const trap=()=>{calls++;throw Error('context trap');};const valid=context(),revoked=Proxy.revocable(valid,{});revoked.revoke();
  for(const fake of [{...valid},Object.defineProperty({},'language',{get:trap}),new Proxy(valid,{get:trap,getPrototypeOf:trap}),revoked.proxy]){
    assert.throws(()=>decodeComponentDomain(source,source.root,fake),TypeError);assert.throws(()=>decodeComponentStyle(source,source.root,fake),TypeError);
    assert.throws(()=>decodeComponentHoverEvent(source,source.root,fake),TypeError);
    const flat=ops(JSON.stringify('{"text":"x"}'),budget);assert.throws(()=>decodeFlatComponentDomain(flat,flat.root,32767,fake),TypeError);
  }
  const other=ops('{"action":"show_text","contents":"x"}',createComponentDecodeBudget());
  assert.throws(()=>decodeComponentHoverEvent(source,other.root),error=>!isComponentCodecDataError(error));assert.equal(calls,0);
  const deep=createComponentDecodeBudget(),text='['.repeat(510)+'{"text":"x","hoverEvent":{"action":"show_text","contents":"tip"}}'+']'.repeat(510),root=ops(text,deep);
  assert.equal(decodeComponentDomain(root,root.root).style.hoverEvent?.action,'show_text');assert.equal(deep.usage().peakDepth,512);assert.equal(deep.usage().depth,0);
  const limited=createComponentDecodeBudget({maxDepth:511});
  assert.throws(()=>{const input=ops(text,limited);return decodeComponentDomain(input,input.root);},ComponentDecodeBudgetError);assert.equal(limited.usage().depth,0);
});

test('Hover生成及旧式转换守住精确累计节点、文本和工作量边界，失败不返还额度',()=>{
  const inputs=[
    {action:'show_text',contents:{text:'x',bold:false,extra:['tail']}},
    {action:'show_entity',contents:{type:'player',id:[0,0,0,0,1],name:'n'}},
    {action:'show_entity',contents:{type:'unknown:entity',id:'bad',name:{}}},
    {action:'show_entity',value:legacy('{"text":"n"}')},
    {action:'show_entity',value:legacy('{"type":"text","text":"n","bold":2}')},
    {action:'show_entity',value:legacy('{}','Upper:Bad','bad')},
    {action:'show_entity',value:legacy('{')},
    {action:'show_entity',value:legacy('{"translate":"k","with":[{"hidden":null}]}')},
  ];
  for(const input of inputs){
    const baseline=createComponentDecodeBudget(),expected=outcome(input,baseline),usage=baseline.usage();assert.equal(usage.depth,0);
    for(const [key,value] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps]])){
      assert.deepEqual(outcome(input,createComponentDecodeBudget({[key]:value})),expected);
      const less=createComponentDecodeBudget({[key]:value-1});assert.throws(()=>outcome(input,less),ComponentDecodeBudgetError);assert.equal(less.usage().depth,0);
    }
  }
  const budget=createComponentDecodeBudget(),invalid={action:'show_entity',value:legacy('{')};
  outcome(invalid,budget);const once=budget.usage();outcome(invalid,budget);assert.ok(budget.usage().nodes>once.nodes&&budget.usage().steps>once.steps);
  assert.equal(outcome({action:'show_text',contents:'recovered'},budget).status,'success');
});

test('程序recover可返回真实后继任务，外来预算失败先于恢复回调拒绝',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget),program=control.program();let recovered=0;
  const hard=new TypeError('child');
  assert.equal(program.run(program.recover(()=>{throw hard;},error=>{assert.equal(error,hard);recovered++;return program.map(()=>7,value=>value+2);})),9);
  const foreign=createComponentCodecControl(createComponentDecodeBudget()).partialFailure('foreign',1);
  assert.throws(()=>program.run(program.recover(()=>{throw foreign;},()=>{recovered++;return 0;})),error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentFailure');
  assert.equal(recovered,1);assert.equal(budget.usage().depth,0);
  let traps=0;const prototype=new Proxy({},{getPrototypeOf(){traps++;throw Error('prototype trap');}});
  const opaque=Object.setPrototypeOf(new Error('opaque'),prototype);
  assert.throws(()=>program.run(program.recover(()=>{throw opaque;},error=>{assert.equal(error,opaque);throw error;})),error=>error===opaque);
  assert.equal(traps,0);
});

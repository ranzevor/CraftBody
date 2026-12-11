import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { parseComponentSnbt } from '../src/adapters/minecraft/componentSnbt.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeComponentDomain, decodeCompleteComponentTask, requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { readComponentItemContext, withComponentItemContext } from '../src/adapters/minecraft/componentItemContext.js';
import { decodeItemNbtStack, requireItemNbtStack } from '../src/adapters/minecraft/itemNbtComponent.js';
import { createComponentTextContext } from '../src/adapters/minecraft/componentText.js';
import { loadComponentLanguage } from '../src/adapters/minecraft/componentLanguage.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} text @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function source(text,limits={}) {
  const budget=createComponentDecodeBudget(limits),ops=createComponentDomainOps('json',parseComponentJson(text,budget),budget);
  const dynamic=/** @type {Record<string,string[]>} */({'minecraft:enchantment':['minecraft:sharpness'],
    'minecraft:trim_pattern':['minecraft:sentry'],'minecraft:trim_material':['minecraft:gold'],'minecraft:jukebox_song':['minecraft:cat']});
  const values=createRegistryCodecValues(ops,(registry,id)=>(dynamic[registry]??minecraftBuiltInRegistryCatalog.entriesByRegistry(registry))?.includes(id)===true,
    {itemDefaults:builtinItemDefaults});
  return {ops,budget,values,
    decode:()=>withComponentItemContext(values,builtinItemDefaults,()=>decodeComponentDomain(ops,ops.root))};
}

/** @param {string|object} contents */
function component(contents) {return {text:'物品',hoverEvent:{action:'show_item',contents}};}
/** @param {any} stack @param {string} type */
function entry(stack,type) {return stack.components.find((/** @type {any} */ value)=>value.type==='minecraft:'+type)?.value;}
/** @param {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} value */
function shownItem(value) {
  const hover=value.style.hoverEvent;
  assert.equal(hover?.action,'show_item');
  if(hover?.action!=='show_item')throw new Error('缺少物品Hover。');
  return hover.value;
}

test('现代Hover使用完整默认目录并保留FULL与SIMPLE来源',()=>{
  for(const contents of ['diamond_sword',{id:'diamond_sword',count:3,components:{damage:7}}]){
    const current=source(JSON.stringify(component(contents))),decoded=current.decode();
    const stack=shownItem(decoded);
    assert.equal(stack?.id,'minecraft:diamond_sword');
    assert.equal(stack?.count,typeof contents==='string'?1:3);
    assert.equal(entry(stack,'damage'),typeof contents==='string'?0:7);
    assert.equal(requireItemNbtStack(stack,current.values,current.ops.readField(current.ops.readField(current.ops.root,'hoverEvent'),'contents'),
      builtinItemDefaults,typeof contents==='string'?'simple':'full'),stack);
    assert.throws(()=>requireItemNbtStack(stack,current.values,current.ops.root,builtinItemDefaults,'full'),TypeError);
    assert.equal(readComponentItemContext(current.ops),null);
  }
});

test('JSON物品组件保留注册引用、映射键、资料及复合NBT数值宽度',()=>{
  const text='{"id":"diamond_sword","components":{'+
    '"enchantments":{"sharpness":5},"block_state":{"facing":"north"},'+
    '"profile":{"properties":{"textures":["value"]}},'+
    '"custom_data":{"big":9007199254740993,"flag":true,"mix":[1,"x",{"":2}]},'+
    '"instrument":{"sound_event":"entity.goat.horn_break","use_duration":140,"range":256},'+
    '"tool":{"rules":[{"blocks":"#logs","speed":2}]},'+
    '"map_decorations":{"marker":{"type":"player","x":1,"z":2,"rotation":30}}}}';
  const current=source(text),stack=decodeItemNbtStack(current.values,current.ops.root,builtinItemDefaults);
  assert.equal(entry(stack,'enchantments').levels[0].id,'minecraft:sharpness');
  assert.equal(entry(stack,'block_state').facing,'north');
  assert.equal(entry(stack,'profile').properties[0].name,'textures');
  const data=entry(stack,'custom_data').value;
  assert.equal(data.big.type,'long');assert.equal(data.big.value,9007199254740993n);
  assert.equal(data.flag.type,'byte');assert.equal(data.flag.value,1);
  assert.equal(data.mix.type,'list');assert.equal(data.mix.value.type,'compound');
  assert.equal(data.mix.value.value[0][''].value,1);
  assert.equal(data.mix.value.value[2][''].type,'compound');
  assert.equal(entry(stack,'instrument').value.sound_event.id,'minecraft:entity.goat.horn_break');
  assert.equal(entry(stack,'tool').rules[0].blocks,'#minecraft:logs');
  assert.equal(entry(stack,'map_decorations').marker.type,'minecraft:player');
});

test('物品名称、Lore、签名书页与注册描述内的Hover共享默认目录',()=>{
  const inner=JSON.stringify(component('golden_apple'));
  const current=source(JSON.stringify({id:'diamond_sword',components:{custom_name:inner,lore:[inner],
    written_book_content:{title:'书',author:'作者',pages:[inner]},
    trim:{material:{asset_name:'gold',ingredient:'gold_ingot',item_model_index:0.6,description:component('netherite_helmet')},pattern:'sentry'},
    jukebox_playable:{song:{sound_event:'music_disc.cat',description:component('music_disc_cat'),length_in_seconds:185,comparator_output:1}}
  }}));
  const stack=decodeItemNbtStack(current.values,current.ops.root,builtinItemDefaults);
  for(const field of [entry(stack,'custom_name'),entry(stack,'lore').lines[0],entry(stack,'written_book_content').pages[0].raw]){
    assert.equal(requireCompleteComponentDomain(field),field);
    assert.equal(field.style.hoverEvent.value.id,'minecraft:golden_apple');
  }
  assert.equal(entry(stack,'lore').styledLines[0].style.italic,true);
  assert.equal(entry(stack,'trim').material.value.description.style.hoverEvent.value.id,'minecraft:netherite_helmet');
  assert.equal(entry(stack,'jukebox_playable').song.value.description.style.hoverEvent.value.id,'minecraft:music_disc_cat');
});

test('互递归经同一程序累积深度并在失败后释放全部作用域',()=>{
  let contents=/** @type {any} */({id:'diamond_sword'});
  for(let index=0;index<64;index++)contents={id:'chest',components:{container:[{slot:0,item:contents}]}};
  const current=source(JSON.stringify(component(contents))),decoded=current.decode();
  let stack=shownItem(decoded);
  for(let index=0;index<64;index++)stack=entry(stack,'container').items[0];
  assert.equal(stack.id,'minecraft:diamond_sword');assert.equal(current.budget.usage().depth,0);
  const limited=source(JSON.stringify(component(contents))),releases=Array.from({length:450},()=>limited.budget.enter());
  try {assert.throws(()=>limited.decode(),error=>isComponentDecodeBudgetError(error));}
  finally {for(const release of releases.reverse())release();}
  assert.equal(limited.budget.usage().depth,0);assert.equal(readComponentItemContext(limited.ops),null);
  const foreign=source(JSON.stringify(component('diamond_sword')));
  withComponentItemContext(current.values,builtinItemDefaults,()=>assert.equal(readComponentItemContext(foreign.ops),null));
});

test('失败partial保留已解码物品项，组件partial不能取得独立展开资格',()=>{
  const current=source('{"id":"chest","components":{"container":[{"slot":0,"item":{"id":"diamond_sword"}},{"slot":1,"item":{"id":"missing:item"}}]}}');
  /** @type {any} */let partial;
  assert.throws(()=>current.ops.control.map(()=>decodeItemNbtStack(current.values,current.ops.root,builtinItemDefaults),value=>{partial=value;return value;}),isComponentCodecDataError);
  assert.equal(entry(partial,'container').items[0].id,'minecraft:diamond_sword');
  assert.equal(current.budget.usage().depth,0);assert.equal(readComponentItemContext(current.ops),null);
  const invalid=source('{"text":"test","extra":["valid",false]}');
  /** @type {any} */let componentPartial;
  assert.throws(()=>invalid.ops.control.map(()=>invalid.ops.control.program().run(decodeCompleteComponentTask(invalid.ops,invalid.ops.root)),
    value=>{componentPartial=value;return value;}),isComponentCodecDataError);
  assert.ok(componentPartial);assert.throws(()=>requireCompleteComponentDomain(componentPartial),TypeError);
});

test('旧式物品Hover以同预算SNBT FULL入口解码',()=>{
  const current=source('{}');
  const language=loadComponentLanguage('{}',current.budget),textContext=createComponentTextContext(language);
  const wrapper=createComponentDomainOps('nbt',parseComponentSnbt('{text:"old",hoverEvent:{action:"show_item",value:{text:\'{id:"diamond_sword",count:2,components:{damage:9}}\'}}}',current.budget),current.budget);
  const result=withComponentItemContext(current.values,builtinItemDefaults,()=>decodeComponentDomain(wrapper,wrapper.root,textContext));
  const stack=shownItem(result);
  assert.equal(stack.id,'minecraft:diamond_sword');
  assert.equal(stack.count,2);assert.equal(entry(stack,'damage'),9);
});

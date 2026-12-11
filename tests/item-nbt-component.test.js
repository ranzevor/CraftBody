import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { readFileSync } from 'node:fs';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createRegistryCodecValues, UnsupportedRegistryCodecError } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeItemNbtComponent, decodeItemNbtStack, requireItemNbtStack } from '../src/adapters/minecraft/itemNbtComponent.js';

/** @type {{items:import('../src/contracts/item-rules.js').BuiltinItemPrototype[]}} */
const defaults = JSON.parse(readFileSync(new URL('../var/item-rules/1.21.1/items-1.21.1.json', import.meta.url), 'utf8'));

/** @param {Record<string,any>} value */const compound=value=>({type:'compound',value});
/** @param {string} value */const string=value=>({type:'string',value});
/** @param {number} value */const int=value=>({type:'int',value});
/** @param {any} input */
function source(input) {
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',input,budget);
  const dynamic=/** @type {Record<string,string[]>} */({'minecraft:enchantment':['minecraft:sharpness'],
    'minecraft:trim_material':['minecraft:gold'],'minecraft:trim_pattern':['minecraft:sentry'],
    'minecraft:banner_pattern':['minecraft:base'],'minecraft:jukebox_song':['minecraft:cat']});
  const values=createRegistryCodecValues(ops,(registry,id)=>(dynamic[registry]??minecraftBuiltInRegistryCatalog.entriesByRegistry(registry))?.includes(id)===true);
  return {ops,values,budget};
}

test('NBT SINGLE入口物化全部1332个非空气默认物品',()=>{
  for(const item of defaults.items.slice(1)){
    const {ops,values}=source(compound({id:string(item.id)}));
    const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults);
    assert.equal(result.id,item.id);assert.equal(result.count,1);
    assert.equal(result.components.length,Object.keys(item.components).length);
    assert.ok(Object.isFrozen(result));assert.equal(requireItemNbtStack(result,values,ops.root,builtinItemDefaults),result);
  }
});

test('NBT组件共用名称附魔Lore与属性语义，SINGLE忽略count字段',()=>{
  const {ops,values}=source(compound({id:string('diamond_sword'),count:int(64),components:compound({
    custom_name:string('"名字"'),enchantments:compound({'minecraft:sharpness':int(5)}),
    lore:{type:'list',value:{type:'string',value:['"说明"']}},
    attribute_modifiers:{type:'list',value:{type:'compound',value:[{type:string('minecraft:generic.attack_damage'),id:string('custom:attack'),amount:{type:'double',value:7},operation:string('add_value')}]}}
  })}));
  const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults);
  const entries=new Map(result.components.map(entry=>[entry.type,entry.value]));
  assert.equal(result.count,1);assert.equal(entries.get('minecraft:custom_name').contents.text,'名字');
  assert.deepEqual(entries.get('minecraft:enchantments'),{levels:[{id:'minecraft:sharpness',level:5}],showInTooltip:true});
  assert.equal(entries.get('minecraft:lore').styledLines[0].style.italic,true);
  assert.equal(entries.get('minecraft:attribute_modifiers').modifiers[0].slot,'any');
});

test('NBT组合物品复用固定默认规则，FULL数量与移除语义独立',()=>{
  const {ops,values}=source(compound({id:string('stone'),count:int(2),components:compound({
    '!minecraft:rarity':compound({}),bundle_contents:{type:'list',value:{type:'compound',value:[{
      id:string('diamond_sword'),count:int(3),components:compound({damage:int(4)})
    }]}}
  })}));
  const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults,'full');
  assert.equal(result.count,2);assert.equal(result.components.some(entry=>entry.type==='minecraft:rarity'),false);
  const child=result.components.find(entry=>entry.type==='minecraft:bundle_contents')?.value.items[0];
  assert.equal(child.id,'minecraft:diamond_sword');assert.equal(child.count,3);
  assert.equal(child.components.find((/** @type {any} */ entry)=>entry.type==='minecraft:damage').value,4);
  assert.throws(()=>requireItemNbtStack(result,values,ops.root,builtinItemDefaults),TypeError);
});

test('NBT尚未实现的组件返回明确错误，范围失败与来源混用被拒绝',()=>{
  const unsupported=source(compound({}));
  assert.throws(()=>decodeItemNbtComponent(unsupported.values,'minecraft:creative_slot_lock',unsupported.ops.root),UnsupportedRegistryCodecError);
  const invalid=source(int(0));assert.throws(()=>decodeItemNbtComponent(invalid.values,'minecraft:max_stack_size',invalid.ops.root));
  const a=source(compound({id:string('stone')})),b=source(compound({id:string('stone')}));
  const result=decodeItemNbtStack(a.values,a.ops.root,builtinItemDefaults);
  assert.throws(()=>requireItemNbtStack(result,b.values,b.ops.root,builtinItemDefaults),TypeError);
});

test('NBT容器槽位与工具规则保留位置、默认准备数据和空槽',()=>{
  const {ops,values}=source(compound({id:string('stone'),components:compound({
    container:{type:'list',value:{type:'compound',value:[{slot:int(2),item:compound({id:string('diamond_sword')})}]}},
    tool:compound({rules:{type:'list',value:{type:'compound',value:[{blocks:string('#minecraft:logs'),speed:{type:'float',value:2},correct_for_drops:{type:'byte',value:0}}]}}})
  })}));
  const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults),entries=new Map(result.components.map(entry=>[entry.type,entry.value]));
  assert.equal(entries.get('minecraft:container').items[0],null);assert.equal(entries.get('minecraft:container').items[2].id,'minecraft:diamond_sword');
  assert.deepEqual(entries.get('minecraft:tool').rules,[{blocks:'#minecraft:logs',speed:2,correct_for_drops:false}]);
  assert.equal(entries.get('minecraft:tool').default_mining_speed,1);assert.equal(entries.get('minecraft:tool').damage_per_block,1);
});

test('NBT烟花磁石和方块状态按持久化字段及默认值解析',()=>{
  const {ops,values}=source(compound({id:string('stone'),components:compound({
    fireworks:compound({flight_duration:int(2),explosions:{type:'list',value:{type:'compound',value:[{shape:string('star')}]}}}),
    lodestone_tracker:compound({target:compound({dimension:string('overworld'),pos:{type:'intArray',value:[-5,64,10]}})}),
    block_state:compound({facing:string('south')}),
    bees:{type:'list',value:{type:'compound',value:[{ticks_in_hive:int(1),min_ticks_in_hive:int(20)}]}}
  })}));
  const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults),entries=new Map(result.components.map(entry=>[entry.type,entry.value]));
  assert.equal(entries.get('minecraft:fireworks').explosions[0].shape,'star');
  assert.equal(entries.get('minecraft:lodestone_tracker').target.position.x,-5);assert.equal(entries.get('minecraft:lodestone_tracker').tracked,true);
  assert.equal(entries.get('minecraft:block_state').facing,'south');assert.equal(entries.get('minecraft:bees')[0].entity_data.type,'compound');
});

test('全部55种持久化组件经SINGLE物品入口解析，瞬时组件保持独立',()=>{
  /** @param {string} type @param {any[]} entries */const list=(type,entries)=>({type:'list',value:{type,value:entries}});
  const boolean={type:'byte',value:1},empty=compound({});
  const samples=/** @type {Record<string,any>} */({
    custom_data:empty,max_stack_size:int(64),max_damage:int(10),damage:int(0),unbreakable:empty,
    custom_name:string('"名字"'),item_name:string('"物品"'),lore:list('string',['"说明"']),rarity:string('common'),
    enchantments:empty,can_place_on:empty,can_break:empty,attribute_modifiers:list('compound',[]),custom_model_data:int(0),
    hide_additional_tooltip:empty,hide_tooltip:empty,repair_cost:int(0),enchantment_glint_override:boolean,intangible_projectile:empty,
    food:compound({nutrition:int(1),saturation:{type:'float',value:1}}),fire_resistant:empty,tool:compound({rules:list('compound',[])}),
    stored_enchantments:empty,dyed_color:int(0),map_color:int(0),map_id:int(1),map_decorations:empty,
    charged_projectiles:list('compound',[]),bundle_contents:list('compound',[]),potion_contents:empty,
    suspicious_stew_effects:list('compound',[]),writable_book_content:empty,
    written_book_content:compound({title:string('标题'),author:string('作者'),pages:list('string',['"正文"'])}),
    trim:compound({material:string('gold'),pattern:string('sentry')}),debug_stick_state:empty,
    entity_data:compound({id:string('minecraft:armor_stand')}),bucket_entity_data:empty,block_entity_data:compound({id:string('minecraft:chest')}),
    instrument:string('ponder_goat_horn'),ominous_bottle_amplifier:int(0),jukebox_playable:compound({song:string('cat')}),
    recipes:list('string',[]),lodestone_tracker:empty,firework_explosion:compound({shape:string('star')}),fireworks:empty,
    profile:string('Player'),note_block_sound:string('custom:sound'),banner_patterns:list('compound',[]),base_color:string('white'),
    pot_decorations:list('string',[]),container:list('compound',[]),block_state:empty,bees:list('compound',[]),lock:string('key'),
    container_loot:compound({loot_table:string('chests/simple_dungeon')})
  });
  const types=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:data_component_type');assert.ok(types);
  assert.equal(Object.keys(samples).length,55);
  for(const type of types.filter(type=>!['minecraft:creative_slot_lock','minecraft:map_post_processing'].includes(type))){
    const sample=samples[type.slice('minecraft:'.length)];assert.ok(sample,type);
    const {ops,values}=source(compound({id:string('stone'),components:compound({[type]:sample})}));
    const result=decodeItemNbtStack(values,ops.root,builtinItemDefaults);
    assert.ok(result.components.some(component=>component.type===type),type);
  }
});

test('持久化名称和书页消费FLAT JSON，网络Component形状被拒绝',()=>{
  const flat=source(string('{"text":"标题"}'));
  assert.equal(decodeItemNbtComponent(flat.values,'minecraft:custom_name',flat.ops.root).contents.text,'标题');
  const raw=source(compound({text:string('标题')}));
  assert.throws(()=>decodeItemNbtComponent(raw.values,'minecraft:custom_name',raw.ops.root));
  const book=source(compound({title:compound({raw:string('书名'),filtered:string('过滤书名')}),author:string('作者'),
    pages:{type:'list',value:{type:'compound',value:[{raw:string('"原文"'),filtered:string('"过滤文"')}]}}}));
  const result=decodeItemNbtComponent(book.values,'minecraft:written_book_content',book.ops.root);
  assert.equal(result.pages[0].raw.contents.text,'原文');assert.equal(result.pages[0].filtered.contents.text,'过滤文');
  assert.equal(result.title.filtered,'过滤书名');
});

test('持久化效果保留默认图标和隐藏效果，食物转换使用SINGLE数量语义',()=>{
  const data=source(compound({nutrition:int(1),saturation:{type:'float',value:0.5},using_converts_to:compound({id:string('stone'),count:int(9)}),
    effects:{type:'list',value:{type:'compound',value:[{effect:compound({id:string('speed'),show_particles:{type:'byte',value:0},
      hidden_effect:compound({amplifier:int(2),duration:int(30)})})}]}}}));
  const food=decodeItemNbtComponent(data.values,'minecraft:food',data.ops.root,builtinItemDefaults);
  assert.equal(food.using_converts_to.count,1);assert.equal(food.effects[0].probability,1);
  assert.equal(food.effects[0].effect.show_icon,false);assert.equal(food.effects[0].effect.hidden_effect.amplifier,2);
});

test('持久化CustomData支持SNBT并对实体和方块实体检查id',()=>{
  const snbt=source(string('{id:"minecraft:chest",Items:[]}'));
  assert.equal(decodeItemNbtComponent(snbt.values,'minecraft:block_entity_data',snbt.ops.root).value.id.value,'minecraft:chest');
  const missing=source(compound({}));assert.throws(()=>decodeItemNbtComponent(missing.values,'minecraft:entity_data',missing.ops.root));
  assert.equal(decodeItemNbtComponent(missing.values,'minecraft:bucket_entity_data',missing.ops.root).type,'compound');
});

test('持久化资料支持四整数UUID及两种属性形式',()=>{
  const data=source(compound({name:string('Player'),id:{type:'intArray',value:[0x12345678,-1698898192,0x12345678,-1698898192]},
    properties:compound({textures:{type:'list',value:{type:'string',value:['texture']}}})}));
  const profile=decodeItemNbtComponent(data.values,'minecraft:profile',data.ops.root);
  assert.equal(profile.id,'12345678-9abc-def0-1234-56789abcdef0');
  assert.deepEqual(profile.properties,[{name:'textures',value:'texture',signature:null}]);
  const signed=source(compound({properties:{type:'list',value:{type:'compound',value:[{name:string('textures'),value:string('texture'),signature:string('sig')}]}}}));
  assert.equal(decodeItemNbtComponent(signed.values,'minecraft:profile',signed.ops.root).properties[0].signature,'sig');
  const bad=source(string('bad name'));assert.throws(()=>decodeItemNbtComponent(bad.values,'minecraft:profile',bad.ops.root));
});

test('持久化纹饰乐器与旗帜复用注册定义，保留内联描述与资源键',()=>{
  const material=compound({asset_name:string('custom_gold'),ingredient:string('gold_ingot'),item_model_index:{type:'float',value:0.5},description:string('金')});
  const trim=source(compound({material,pattern:string('sentry'),show_in_tooltip:{type:'byte',value:0}}));
  const result=decodeItemNbtComponent(trim.values,'minecraft:trim',trim.ops.root);
  assert.equal(result.material.value.description.contents.text,'金');assert.equal(result.pattern.id,'minecraft:sentry');assert.equal(result.showInTooltip,false);
  const instrument=source(compound({sound_event:string('minecraft:ambient.cave'),use_duration:int(140),range:{type:'float',value:256}}));
  assert.equal(decodeItemNbtComponent(instrument.values,'minecraft:instrument',instrument.ops.root).value.use_duration,140);
  const flag=source({type:'list',value:{type:'compound',value:[{pattern:string('base'),color:string('red')}]}});
  assert.equal(decodeItemNbtComponent(flag.values,'minecraft:banner_patterns',flag.ops.root)[0].pattern.id,'minecraft:base');
});

test('持久化方块谓词归一集合和边界，炖菜仅对无效duration采用原生默认',()=>{
  const predicate=source(compound({predicates:{type:'list',value:{type:'compound',value:[{
    blocks:string('#minecraft:logs'),state:compound({axis:compound({max:string('z')})}),nbt:string('{CustomName:"箱子"}')
  }]}},show_in_tooltip:{type:'byte',value:0}}));
  const result=decodeItemNbtComponent(predicate.values,'minecraft:can_place_on',predicate.ops.root);
  assert.deepEqual(result.predicates[0].blocks,{kind:'tag',tag:'minecraft:logs'});
  assert.deepEqual(result.predicates[0].state,[{name:'axis',min:null,max:'z'}]);
  assert.equal(result.predicates[0].nbt.value.CustomName.value,'箱子');
  const stew=source({type:'list',value:{type:'compound',value:[{id:string('speed'),duration:string('bad')},{id:string('speed'),duration:int(0)}]}});
  const effects=decodeItemNbtComponent(stew.values,'minecraft:suspicious_stew_effects',stew.ops.root);
  assert.equal(effects[0].duration,160);assert.equal(effects[1].duration,0);
});

import { minecraftBlockRules } from './blockRulesData.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { readItemStackEnvelopeTask } from './itemStackEnvelope.js';
import { materializeItemDefaultComponent } from './itemDefaultComponents.js';
import { decodeWritableBookContent } from './writableBookContent.js';
import { inheritComponentDomainStyle, decodeCompleteComponentTask } from './componentDomain.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { parseComponentJson } from './componentJson.js';
import { decodeComponentStyle } from './componentStyle.js';
import { types } from 'node:util';
import { decodeCompleteFlatComponentTask } from './componentFlat.js';
import { decodeItemRegistryEntry } from './registryItemCodecs.js';
import { parseComponentSnbt } from './componentSnbt.js';
import { withComponentItemContext } from './componentItemContext.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
/** @typedef {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} Defaults */
/** @typedef {Readonly<{id:string,count:number,components:readonly Readonly<{type:string,value:any}>[],patch:readonly Readonly<{type:string,removed:boolean,value:any}>[]}>} ItemNbtStack */
const itemNames=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')??[];
/** @type {WeakMap<object,{ops:Values['ops'],input:unknown,defaults:Defaults,variant:string}>} */
const stacks=new WeakMap();

/** @param {Values} value @param {unknown} input */
function mapFields(value,input) {
  const fields=value.ops.readMap(input);
  if(value.ops.kind==='json')return /** @type {readonly {key:string,value:unknown}[]} */(fields);
  value.ops.budget.reserve(1+Object.keys(fields).length*3,0);
  return Object.freeze(Object.entries(fields).map(([key,field])=>Object.freeze({key,value:field})));
}

/** @param {Values} value @param {unknown} input */
function enchantmentLevels(value,input) {
  const fields=mapFields(value,input),levels=[],seen=new Set();
  value.ops.budget.reserve(1+fields.length*3,0);
  for(const {key,value:field} of fields){
    const id=value.referenceKey('minecraft:enchantment',key);
    if(seen.has(id))value.fail('附魔组件包含重复的规范名称。');
    seen.add(id);levels.push(Object.freeze({id,level:value.range(value.int,0,255)(field)}));
  }
  return Object.freeze(levels);
}

/** @param {Values} value @param {unknown} input */
function enchantments(value,input) {
  return value.ops.control.withAlternative(()=>{
    const result=value.record(input,{levels:field=>enchantmentLevels(value,field),show_in_tooltip:value.optional(value.boolean,true)});
    value.ops.budget.reserve(3,19);return Object.freeze({levels:result.levels,showInTooltip:result.show_in_tooltip});
  },()=>Object.freeze({levels:enchantmentLevels(value,input),showInTooltip:true}));
}

/** @param {Values} value @param {import('./componentDomain.js').ComponentDomain[]} lines */
function styleLore(value,lines) {
  if(lines.length>256)value.fail('Lore不能超过256行。');
  const raw=parseComponentJson('{"color":"dark_purple","italic":true}',value.ops.budget);
  const ops=createComponentDomainOps('json',raw,value.ops.budget),style=decodeComponentStyle(ops,ops.root);
  value.ops.budget.reserve(3+lines.length,16);
  return Object.freeze({lines,styledLines:Object.freeze(lines.map((/** @type {any} */ line)=>inheritComponentDomainStyle(line,style,value.ops.budget)))});
}

/** @param {Values} value @param {unknown} input */
function attributes(value,input) {
  const read=value.list(field=>value.record(field,{type:value.reference('minecraft:attribute'),id:value.resource,
    amount:value.double,operation:value.enumeration(['add_value','add_multiplied_base','add_multiplied_total']),
    slot:value.optional(value.enumeration(['any','mainhand','offhand','hand','feet','legs','chest','head','armor','body']),'any')}));
  return value.ops.control.withAlternative(()=>{
    const result=value.record(input,{modifiers:read,show_in_tooltip:value.optional(value.boolean,true)});
    value.ops.budget.reserve(3,25);return Object.freeze({modifiers:result.modifiers,showInTooltip:result.show_in_tooltip});
  },()=>Object.freeze({modifiers:read(input),showInTooltip:true}));
}

/** @param {Values} value @param {unknown} input */
function firework(value,input) {
  return value.record(input,{shape:value.enumeration(['small_ball','large_ball','star','creeper','burst']),
    colors:value.optional(value.list(value.int),Object.freeze([])),fade_colors:value.optional(value.list(value.int),Object.freeze([])),
    has_trail:value.optional(value.boolean,false),has_twinkle:value.optional(value.boolean,false)});
}

/** @param {Values} value @param {readonly {slot:number,item:ItemNbtStack}[]} slots */
function containerItems(value,slots) {
  if(slots.length>256)value.fail('容器内容不能超过256个槽位条目。');
  const count=slots.reduce((/** @type {number} */ max,/** @type {any} */ entry)=>Math.max(max,entry.slot+1),0);
  value.ops.budget.reserve(count+2,5);
  const items=Array(count).fill(null);
  for(const slot of slots)items[slot.slot]=slot.item;
  return Object.freeze({items:Object.freeze(items)});
}

/** @param {Values} value @param {unknown} input */
function tool(value,input) {
  const result=value.record(input,{rules:value.list(field=>value.record(field,{
    blocks:value.holderSet('minecraft:block'),speed:value.optional(value.positiveFloat),correct_for_drops:value.optional(value.boolean)
  })),default_mining_speed:value.optional(value.float,1),damage_per_block:value.optional(value.range(value.int,0,2147483647),1)});
  value.ops.budget.reserve(2+result.rules.length*4,41);
  const rules=result.rules.map((/** @type {any} */ rule)=>Object.freeze({
    blocks:rule.blocks.kind==='tag'?'#'+rule.blocks.tagRef:rule.blocks.entries,
    ...(rule.speed===null?{}:{speed:rule.speed}),...(rule.correct_for_drops===null?{}:{correct_for_drops:rule.correct_for_drops})
  }));
  return Object.freeze({...result,rules:Object.freeze(rules)});
}

/** @param {Values} value @param {unknown} input @param {string} id @returns {any} */
function effectDetails(value,input,id) {
  const release=value.ops.budget.enter();
  try {
    const result=value.record(input,{amplifier:value.optional(value.range(value.int,0,255),0),duration:value.optional(value.int,0),
      ambient:value.optional(value.boolean,false),show_particles:value.optional(value.boolean,true),show_icon:value.optional(value.boolean),
      hidden_effect:value.optional(field=>effectDetails(value,field,id))});
    value.ops.budget.reserve(9,73);
    return Object.freeze({...result,id,show_icon:result.show_icon??result.show_particles});
  } finally {release();}
}

/** @param {Values} value @param {unknown} input */
function effect(value,input) {
  const id=value.ops.control.required(value.ops.readField(input,'id'),value.reference('minecraft:mob_effect'));
  return effectDetails(value,input,id);
}

/** @param {Values} value @param {unknown} input */
function playerName(value,input) {
  const name=value.string(input);value.ops.budget.step(name.length+1);
  if(name.length>16||/[\x00-\x20\x7f-\uffff]/.test(name))value.fail('玩家资料名称需要至多16个可见ASCII字符。');
  return name;
}

/** @param {Values} value @param {unknown} input */
function uuid(value,input) {
  const parts=value.vector(value.int,4)(input);
  value.ops.budget.reserve(10,104);
  const hex=parts.map((/** @type {number} */ part)=>(part>>>0).toString(16).padStart(8,'0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}

/** @param {Values} value @param {unknown} input */
function profileProperties(value,input) {
  return value.ops.control.withAlternative(()=>{
    const fields=mapFields(value,input),properties=[];
    for(const {key:name,value:field} of fields){
      for(const item of value.list(value.string)(field)){
        value.ops.budget.reserve(4,name.length+18);properties.push(Object.freeze({name,value:item,signature:null}));
      }
    }
    return Object.freeze(properties);
  },()=>value.list(field=>value.record(field,{name:value.string,value:value.string,signature:value.optional(value.string)}))(input));
}

/** @param {Values} value @param {unknown} input */
function stateProperties(value,input) {
  const fields=mapFields(value,input),result=[];value.ops.budget.reserve(1+fields.length*4,0);
  for(const {key:name,value:field} of fields){
    const match=value.ops.control.withAlternative(()=>Object.freeze({exact:value.string(field)}),()=>value.record(field,{
      min:value.optional(value.string),max:value.optional(value.string)
    }));
    result.push(Object.freeze({name,...match}));
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
function adventurePredicate(value,input) {
  const predicate=/** @param {unknown} field */field=>{
    const fields=value.record(field,{blocks:value.optional(value.holderSet('minecraft:block')),state:value.optional(item=>stateProperties(value,item)),
      nbt:value.optional(item=>compoundData(value,item,false))});
    value.ops.budget.reserve(5,17);
    const blocks=fields.blocks===null?null:fields.blocks.kind==='tag'?Object.freeze({kind:'tag',tag:fields.blocks.tagRef}):
      Object.freeze({kind:'direct',entries:fields.blocks.entries});
    return Object.freeze({...fields,blocks});
  };
  return value.ops.control.withAlternative(()=>{
    const result=value.record(input,{predicates:value.list(predicate),show_in_tooltip:value.optional(value.boolean,true)});
    value.ops.budget.reserve(3,25);return Object.freeze({predicates:result.predicates,showInTooltip:result.show_in_tooltip});
  },()=>{
    value.ops.budget.reserve(4,25);return Object.freeze({predicates:Object.freeze([predicate(input)]),showInTooltip:true});
  });
}

/** @param {Values} value @param {unknown} input @param {boolean} withId */
function compoundData(value,input,withId) {
  const tag=/** @type {import('../../contracts/nbt-data.js').NbtData} */(value.ops.control.withAlternative(()=>{
    value.ops.readMap(input);return value.ops.kind==='json'?jsonNbt(value,input):input;
  },()=>parseComponentSnbt(value.string(input),value.ops.budget)));
  if(tag.type!=='compound')value.fail('数据组件需要CompoundTag。');
  if(withId&&tag.value.id?.type!=='string')value.fail('实体数据需要字符串id字段。');
  return tag;
}

/** JsonOps选择的数值宽度由convertToJava保留；列表继续复用NbtOps的异型包装与primitive数组构造。
 * @param {Values} value @param {unknown} input */
function jsonNbt(value,input) {
  const {budget}=value.ops;
  /** @param {import('./componentJsonOps.js').ComponentJavaValue} node @returns {import('../../contracts/nbt-data.js').NbtData} */
  function convert(node) {
    budget.step();
    if(node.type==='map') {
      const release=budget.enter();
      try {
        budget.reserve(3+node.value.length,13);
        /** @type {Record<string,import('../../contracts/nbt-data.js').NbtData>} */const fields=Object.create(null);
        for(const entry of node.value){budget.reserve(1,entry.key.length);fields[entry.key]=convert(entry.value);}
        return Object.freeze({type:'compound',value:Object.freeze(fields)});
      } finally {release();}
    }
    if(node.type==='list') {
      const release=budget.enter();
      try {
        budget.reserve(3+node.value.length,13);
        /** @type {Record<string,import('../../contracts/nbt-data.js').NbtData>} */const fields=Object.create(null);
        node.value.forEach((child,index)=>{budget.reserve(1,String(index).length);fields[index]=convert(child);});
        const target=createComponentDomainOps('nbt',{type:'compound',value:fields},budget);
        return /** @type {import('../../contracts/nbt-data.js').NbtData} */(target.createList(node.value.map((_,index)=>target.readField(target.root,String(index)))));
      } finally {release();}
    }
    budget.reserve(3,9+node.type.length);
    if(node.type==='boolean')return Object.freeze({type:'byte',value:node.value?1:0});
    if(node.type==='null')return Object.freeze({type:'end',value:undefined});
    return Object.freeze({type:node.type,value:node.value});
  }
  return convert(value.ops.convertToJava(input));
}

/** @param {Values} value @param {unknown} input @param {string} registry */
function registryHolder(value,input,registry) {
  return value.ops.control.withAlternative(()=>{
    const id=value.reference(registry)(input);value.ops.budget.reserve(3,15);return Object.freeze({kind:'reference',id});
  },()=>{
    const decoded=decodeItemRegistryEntry(value,input,registry);value.ops.budget.reserve(3,15);return Object.freeze({kind:'inline',value:decoded});
  });
}

/** 同一持久化来源和预算中的组件值；返回值不授予完整ItemStack资格。
 * @param {Values} value @param {string} type @param {unknown} input @param {Defaults} [defaults] @returns {any} */
function decodeItemNbtComponentData(value,type,input,defaults) {
  switch(type) {
    case 'minecraft:intangible_projectile':case 'minecraft:hide_additional_tooltip':case 'minecraft:hide_tooltip':case 'minecraft:fire_resistant':
      value.ops.budget.reserve(1,0);return Object.freeze({});
    case 'minecraft:max_stack_size':return value.range(value.int,1,99)(input);
    case 'minecraft:max_damage':return value.range(value.int,1,2147483647)(input);
    case 'minecraft:damage':case 'minecraft:repair_cost':return value.range(value.int,0,2147483647)(input);
    case 'minecraft:custom_model_data':case 'minecraft:map_color':case 'minecraft:map_id':return value.int(input);
    case 'minecraft:ominous_bottle_amplifier':return value.range(value.int,0,4)(input);
    case 'minecraft:rarity':return value.enumeration(['common','uncommon','rare','epic'])(input);
    case 'minecraft:base_color':return value.enumeration(['white','orange','magenta','light_blue','yellow','lime','pink','gray',
      'light_gray','cyan','purple','blue','brown','green','red','black'])(input);
    case 'minecraft:enchantment_glint_override':return value.boolean(input);
    case 'minecraft:note_block_sound':return value.resource(input);
    case 'minecraft:enchantments':case 'minecraft:stored_enchantments':return enchantments(value,input);
    case 'minecraft:attribute_modifiers':return attributes(value,input);
    case 'minecraft:unbreakable':{
      const result=value.record(input,{show_in_tooltip:value.optional(value.boolean,true)});
      value.ops.budget.reserve(2,13);return Object.freeze({showInTooltip:result.show_in_tooltip});
    }
    case 'minecraft:dyed_color':return value.ops.control.withAlternative(()=>{
      const result=value.record(input,{rgb:value.int,show_in_tooltip:value.optional(value.boolean,true)});
      value.ops.budget.reserve(3,16);return Object.freeze({rgb:result.rgb,showInTooltip:result.show_in_tooltip});
    },()=>Object.freeze({rgb:value.int(input),showInTooltip:true}));
    case 'minecraft:custom_data':case 'minecraft:bucket_entity_data':return compoundData(value,input,false);
    case 'minecraft:entity_data':case 'minecraft:block_entity_data':return compoundData(value,input,true);
    case 'minecraft:writable_book_content':return decodeWritableBookContent(value.ops,input);
    case 'minecraft:tool':return tool(value,input);
    case 'minecraft:block_state':{
      const fields=mapFields(value,input),result=Object.create(null);value.ops.budget.reserve(1+fields.length,0);
      for(const {key,value:field} of fields)result[key]=value.string(field);
      return Object.freeze(result);
    }
    case 'minecraft:lodestone_tracker':{
      const result=value.record(input,{target:value.optional(field=>value.record(field,{dimension:value.resource,pos:value.vector(value.int,3)})),tracked:value.optional(value.boolean,true)});
      if(result.target===null)return result;
      const [x,y,z]=result.target.pos;value.ops.budget.reserve(7,32);
      return Object.freeze({target:Object.freeze({dimension:result.target.dimension,position:Object.freeze({x,y,z})}),tracked:result.tracked});
    }
    case 'minecraft:firework_explosion':return firework(value,input);
    case 'minecraft:fireworks':{
      const result=value.record(input,{flight_duration:value.optional(value.range(value.int,0,255),0),explosions:value.optional(value.list(field=>firework(value,field)),Object.freeze([]))});
      if(result.explosions.length>256)value.fail('烟花效果不能超过256项。');return result;
    }
    case 'minecraft:pot_decorations':{
      const result=value.list(value.reference('minecraft:item'))(input);
      if(result.length>4)value.fail('陶罐装饰不能超过四面。');return result;
    }
    case 'minecraft:bees':
      value.ops.budget.reserve(3,17);
      return value.list(field=>value.record(field,{entity_data:value.optional(tag=>compoundData(value,tag,false),Object.freeze({type:'compound',value:Object.freeze({})})),
        ticks_in_hive:value.int,min_ticks_in_hive:value.int}))(input);
    case 'minecraft:potion_contents':return value.ops.control.withAlternative(()=>value.record(input,{
      potion:value.optional(value.reference('minecraft:potion')),custom_color:value.optional(value.int),
      custom_effects:value.optional(value.list(field=>effect(value,field)),Object.freeze([]))
    }),()=>{
      value.ops.budget.reserve(4,33);return Object.freeze({potion:value.reference('minecraft:potion')(input),custom_color:null,custom_effects:Object.freeze([])});
    });
    case 'minecraft:suspicious_stew_effects':return value.list(field=>value.record(field,{
      id:value.reference('minecraft:mob_effect'),duration:value.lenient(value.int,160)
    }))(input);
    case 'minecraft:profile':return value.ops.control.withAlternative(()=>value.record(input,{
      name:value.optional(field=>playerName(value,field)),id:value.optional(field=>uuid(value,field)),
      properties:value.optional(field=>profileProperties(value,field),Object.freeze([]))
    }),()=>{
      value.ops.budget.reserve(4,16);return Object.freeze({name:playerName(value,input),id:null,properties:Object.freeze([])});
    });
    case 'minecraft:can_place_on':case 'minecraft:can_break':return adventurePredicate(value,input);
    case 'minecraft:instrument':return value.ops.control.withAlternative(()=>{
      const id=value.reference('minecraft:instrument')(input);value.ops.budget.reserve(3,15);return Object.freeze({kind:'reference',id});
    },()=>{
      const decoded=value.record(input,{sound_event:value.sound,use_duration:value.range(value.int,1,2147483647),range:value.positiveFloat});
      value.ops.budget.reserve(3,15);return Object.freeze({kind:'inline',value:decoded});
    });
    case 'minecraft:banner_patterns':return value.list(field=>value.record(field,{
      pattern:item=>registryHolder(value,item,'minecraft:banner_pattern'),color:item=>decodeItemNbtComponent(value,'minecraft:base_color',item,defaults)
    }))(input);
    case 'minecraft:lock':return value.string(input);
    case 'minecraft:recipes':return value.list(value.resource)(input);
    case 'minecraft:container_loot':return value.record(input,{
      loot_table:value.resource,seed:value.optional(value.long,0n)
    });
    case 'minecraft:map_decorations': {
      const fields=mapFields(value,input);
      /** @type {Record<string,unknown>} */const result=Object.create(null);
      for(const {key,value:field} of fields) {
        value.ops.budget.step();value.ops.budget.reserve(1,key.length);
        result[key]=value.record(field,{
          type:value.reference('minecraft:map_decoration_type'),x:value.double,z:value.double,rotation:value.float
        });
      }
      return Object.freeze(result);
    }
    case 'minecraft:debug_stick_state': {
      const fields=mapFields(value,input);
      /** @type {Record<string,string>} */const result=Object.create(null);
      for(const {key,value:field} of fields) {
        const block=value.referenceKey('minecraft:block',key);
        const property=value.string(field);
        const properties=minecraftBlockRules.propertiesByName?.(block);
        if(!properties)return value.unsupported('minecraft:block_properties');
        if(!Object.hasOwn(properties,property))value.fail('调试棒引用的方块状态属性不存在。');
        value.ops.budget.reserve(1,block.length);result[block]=property;
      }
      return Object.freeze(result);
    }
    default:return value.unsupported(type);
  }
}

/** 递归组件沿显式程序运行；注册值结构继续使用相同的字段声明。
 * @param {Values} value @returns {Values} */
function itemTaskValues(value) {
  const {ops}=value,program=ops.control.program();
  /** @type {WeakSet<(input:unknown)=>any>} */const optionalReaders=new WeakSet();
  /** @param {(input:any)=>any} read @param {any} [defaultValue] */
  function optional(read,defaultValue=null) {
    const reader=/** @param {unknown} input */input=>program.map(()=>program.strictOptional(input,read),
      token=>program.unwrapOptional(token)??defaultValue);
    optionalReaders.add(reader);return reader;
  }
  /** @param {(input:any)=>any} read @param {any} [defaultValue] */
  function lenient(read,defaultValue=null) {
    const reader=/** @param {unknown} input */input=>program.lenientOptional(input,read,defaultValue);
    optionalReaders.add(reader);return reader;
  }
  /** @param {(input:any)=>any} read */
  function list(read) {
    return /** @param {unknown} input */input=>program.map(()=>program.list(()=>ops.readList(input),
      field=>program.map(()=>read(field),decoded=>{
        ops.budget.reserve(2,5);return Object.freeze({value:decoded});
      }),failed=>ops.createList(failed)),pair=>pair.values);
  }
  /** @param {unknown} input @param {Record<string,(input:any)=>any>} fields @returns {any} */
  function record(input,fields) {
    return program.attempt(()=>{
      ops.readMap(input);const names=Object.keys(fields);
      ops.budget.reserve(names.length+1,names.reduce((sum,name)=>sum+name.length,0));
      return program.record(names.map(name=>()=>{
        const field=ops.readField(input,name),read=fields[name];
        return program.map(()=>optionalReaders.has(read)?read(field):program.required(field,read),decoded=>{
          ops.budget.reserve(2,5);return Object.freeze({value:decoded});
        });
      }),(...pairs)=>{
        /** @type {Record<string,any>} */const result=Object.create(null);
        names.forEach((name,index)=>{result[name]=pairs[index].value;});return Object.freeze(result);
      });
    });
  }
  /** @param {unknown} input @returns {any} */
  function text(input) {return decodeCompleteComponentTask(ops,input);}
  return Object.freeze({...value,optional,lenient,fallback:lenient,list,record,text});
}

/** @param {Values} value @param {unknown} input @param {(input:unknown)=>any} read */
function filterableTask(value,input,read) {
  const program=value.ops.control.program();
  return program.withAlternative(()=>value.record(input,{raw:read,filtered:value.optional(read)}),
    ()=>program.map(()=>read(input),raw=>{
      value.ops.budget.reserve(3,11);return Object.freeze({raw,filtered:null});
    }));
}

/** @param {Values} value @param {unknown} input @param {string} registry */
function registryHolderTask(value,input,registry) {
  const program=value.ops.control.program();
  return program.withAlternative(()=>program.map(()=>value.reference(registry)(input),id=>{
    value.ops.budget.reserve(3,15);return Object.freeze({kind:'reference',id});
  }),()=>program.map(()=>decodeItemRegistryEntry(value,input,registry),decoded=>{
    value.ops.budget.reserve(3,15);return Object.freeze({kind:'inline',value:decoded});
  }));
}

/** ItemStack和Component互递归复用同一显式执行栈及累计预算。
 * @param {Values} value @param {string} type @param {unknown} input @param {Defaults} [defaults] @returns {Readonly<object>} */
export function decodeItemNbtComponentTask(value,type,input,defaults=value.itemDefaults) {
  const program=value.ops.control.program();
  return program.nested(()=>{
    const task=itemTaskValues(value);
    switch(type) {
      case 'minecraft:custom_name':case 'minecraft:item_name':return decodeCompleteFlatComponentTask(value.ops,input);
      case 'minecraft:lore':return program.map(()=>task.list(field=>decodeCompleteFlatComponentTask(value.ops,field))(input),
        lines=>styleLore(value,lines));
      case 'minecraft:charged_projectiles':case 'minecraft:bundle_contents':
        if(!defaults)return value.unsupported('minecraft:item_defaults');
        return program.map(()=>task.list(field=>decodeItemNbtStackTask(value,field,defaults,'full'))(input),items=>{
          value.ops.budget.reserve(2,5);return Object.freeze({items});
        });
      case 'minecraft:container':
        if(!defaults)return value.unsupported('minecraft:item_defaults');
        return program.map(()=>task.list(field=>task.record(field,{slot:value.range(value.int,0,255),
          item:child=>decodeItemNbtStackTask(value,child,defaults,'full')}))(input),slots=>containerItems(value,slots));
      case 'minecraft:food':return task.record(input,{nutrition:value.range(value.int,0,2147483647),saturation:value.float,
        can_always_eat:task.optional(value.boolean,false),eat_seconds:task.optional(value.positiveFloat,Math.fround(1.6)),
        using_converts_to:task.optional(field=>{
          if(!defaults)return value.unsupported('minecraft:item_defaults');
          return decodeItemNbtStackTask(value,field,defaults,'single');
        }),effects:task.optional(value.list(field=>value.record(field,{
          effect:entry=>effect(value,entry),probability:value.optional(value.range(value.float,0,1),1)
        })),Object.freeze([]))});
      case 'minecraft:trim':return program.map(()=>task.record(input,{
        material:field=>registryHolderTask(task,field,'minecraft:trim_material'),
        pattern:field=>registryHolderTask(task,field,'minecraft:trim_pattern'),show_in_tooltip:task.optional(value.boolean,true)
      }),result=>{
        value.ops.budget.reserve(4,28);return Object.freeze({material:result.material,pattern:result.pattern,showInTooltip:result.show_in_tooltip});
      });
      case 'minecraft:jukebox_playable':return program.map(()=>task.record(input,{
        song:field=>{
          const tag=/** @type {{type?:string,kind?:string}} */(field);
          if(tag?.type==='string'||tag?.kind==='string') {
            value.ops.budget.reserve(3,9);return Object.freeze({kind:'key',id:value.resource(field)});
          }
          return registryHolderTask(task,field,'minecraft:jukebox_song');
        },show_in_tooltip:task.optional(value.boolean,true)
      }),result=>{
        value.ops.budget.reserve(3,17);return Object.freeze({song:result.song,showInTooltip:result.show_in_tooltip});
      });
      case 'minecraft:written_book_content':{
        const title=/** @param {unknown} field */field=>{
          const text=value.string(field);if(text.length>32)value.fail('签名书标题不能超过32个UTF-16单元。');return text;
        };
        return task.record(input,{title:field=>filterableTask(task,field,title),author:value.string,
          generation:task.optional(value.range(value.int,0,3),0),
          pages:task.optional(task.list(field=>filterableTask(task,field,item=>decodeCompleteFlatComponentTask(value.ops,item,32767))),Object.freeze([])),
          resolved:task.optional(value.boolean,false)});
      }
      default:return decodeItemNbtComponentData(value,type,input,defaults);
    }
  });
}

/** @param {Values} value @param {string} type @param {unknown} input @param {Defaults} [defaults] @returns {any} */
export function decodeItemNbtComponent(value,type,input,defaults=value.itemDefaults) {
  const decode=()=>value.ops.control.program().run(decodeItemNbtComponentTask(value,type,input,defaults));
  return defaults?withComponentItemContext(value,defaults,decode):decode();
}

/** @param {Values} value @param {unknown} input @param {Defaults} defaults @param {'full'|'single'|'simple'} [variant]
 * @returns {Readonly<object>} */
export function decodeItemNbtStackTask(value,input,defaults,variant='single') {
  const program=value.ops.control.program(),{budget}=value.ops;
  return program.nested(()=>program.flatMap(()=>readItemStackEnvelopeTask(value.ops,input,variant),envelope=>{
    const id=itemNames.indexOf(envelope.id),prototype=defaults.read(id);
    if(!prototype||prototype.id!==envelope.id||prototype.networkId!==id)return value.unsupported('minecraft:item_defaults');
    const effective=new Map();budget.reserve(1,0);
    for(const [type,raw] of Object.entries(prototype.components)){
      budget.reserve(4,type.length+9);effective.set(type,Object.freeze({type,value:materializeItemDefaultComponent(type,raw,budget,defaults)}));
    }
    return program.map(()=>program.list(()=>envelope.patch.entries,entry=>program.map(
      ()=>entry.removed?null:decodeItemNbtComponentTask(value,entry.type,entry.payload,defaults),decoded=>{
        budget.reserve(6,entry.type.length+21);
        return Object.freeze({value:Object.freeze({type:entry.type,removed:entry.removed,value:decoded})});
      }),failed=>failed),pair=>{
      const patch=new Map();budget.reserve(1,0);
      for(const entry of pair.values){
        budget.step();patch.set(entry.type,entry);
        if(entry.removed)effective.delete(entry.type);
        else {budget.reserve(3,9);effective.set(entry.type,Object.freeze({type:entry.type,value:entry.value}));}
      }
      budget.reserve(5+effective.size+patch.size,24);
      const result=Object.freeze({id:envelope.id,count:envelope.count,components:Object.freeze([...effective.values()]),patch:Object.freeze([...patch.values()])});
      stacks.set(result,{ops:value.ops,input,defaults,variant});return result;
    });
  }));
}

/** 完整固定默认目录的持久化入口，保留同Ops、输入、默认目录和变体来源。
 * @param {Values} value @param {unknown} input @param {Defaults} defaults @param {'full'|'single'|'simple'} [variant] @returns {ItemNbtStack} */
export function decodeItemNbtStack(value,input,defaults,variant='single') {
  return withComponentItemContext(value,defaults,()=>value.ops.control.program().run(decodeItemNbtStackTask(value,input,defaults,variant)));
}

/** @param {unknown} input @param {Values} value @param {unknown} source @param {Defaults} defaults @param {'full'|'single'|'simple'} [variant] @returns {ItemNbtStack} */
export function requireItemNbtStack(input,value,source,defaults,variant='single') {
  if(!input||typeof input!=='object'||types.isProxy(input))throw new TypeError('NBT物品需要当前来源签发的值。');
  const origin=stacks.get(input);
  if(!origin||origin.ops!==value.ops||origin.input!==source||origin.defaults!==defaults||origin.variant!==variant)throw new TypeError('NBT物品来源或变体不匹配。');
  return /** @type {ItemNbtStack} */(input);
}

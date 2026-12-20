/** @typedef {'main'|'off'} EatingHand */
/** @typedef {Readonly<{item?:string,components?:Readonly<Record<string,unknown>>,from?:number,hand?:EatingHand,count?:number,targetFood?:number,allowWhenFull?:boolean}>} EatRequest */
/** @typedef {Readonly<{item:string|null,hand:EatingHand|null,consumedCount:number|null,confirmedCount:number,
 * foodBefore:number|null,foodAfter:number|null,inventoryConfirmed:boolean,foodConfirmed:boolean,
 * sentToServer:boolean,reason:string|null,message:string|null,bowlCount?:number,effectsConfirmed?:boolean}>} EatData */

/** @param {string|null|undefined} id */
export function isGoldenApple(id){
  return id==='golden_apple'||id==='minecraft:golden_apple'||id==='enchanted_golden_apple'||id==='minecraft:enchanted_golden_apple';
}

export const soupItems=Object.freeze(['minecraft:mushroom_stew','minecraft:rabbit_stew','minecraft:beetroot_soup']);
/** @param {string|null|undefined} id */
export function isSoupFood(id){
  return typeof id==='string'&&soupItems.includes(id.includes(':')?id:'minecraft:'+id);
}

/** 满饥饿没有可核对的增量。仅在原手扣减与本份附加效果齐全时，允许缺少新的健康包。
 * @param {Pick<EatData,'foodBefore'|'foodAfter'|'foodConfirmed'|'inventoryConfirmed'|'effectsConfirmed'>} facts */
export function fullAppleConfirmed(facts){
  return facts.foodBefore===20&&!facts.foodConfirmed&&(facts.foodAfter===null||facts.foodAfter===20)&&
    facts.inventoryConfirmed&&facts.effectsConfirmed===true;
}

/** 将本份库存消耗与整份确认分开。金苹果还必须核对本次使用的附加效果。
 * @param {EatData} data @param {string} outcome */
export function eatingCountsMatch(data,outcome){
  const {confirmedCount,consumedCount,sentToServer,inventoryConfirmed,foodConfirmed,effectsConfirmed}=data;
  const golden=isGoldenApple(data.item)&&(sentToServer||consumedCount!==0||confirmedCount>0);
  if(golden!==(effectsConfirmed!==undefined)||effectsConfirmed&&!sentToServer)return false;
  if(outcome==='achieved'&&effectsConfirmed===false)return false;
  if(sentToServer&&!inventoryConfirmed&&consumedCount!==null)return false;
  if(!golden&&data.foodBefore===20&&(sentToServer||consumedCount!==0||confirmedCount!==0||inventoryConfirmed||foodConfirmed))return false;
  const full=golden&&data.foodBefore===20;
  if(full&&(foodConfirmed||confirmedCount>0&&(confirmedCount!==1||!fullAppleConfirmed(data))))return false;
  const pending=inventoryConfirmed&&(full?!fullAppleConfirmed(data):!foodConfirmed||effectsConfirmed===false);
  return consumedCount===null?!inventoryConfirmed:consumedCount===confirmedCount+(pending?1:0);
}

/** @param {Record<string,unknown>} properties @param {string[]} [required] */
const record = (properties, required = Object.keys(properties)) => ({ type:'object', properties, required, additionalProperties:false });
/** @param {number} minimum @param {number} maximum */
const integer = (minimum, maximum) => ({ type:'integer', minimum, maximum });
const flag = { type:'boolean' };
const id = { type:'string', maxLength:200, pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$' };
const effect = record({
  id, duration:integer(-1,2147483647), amplifier:integer(0,255), ambient:flag,
  show_particles:flag, show_icon:flag, hidden_effect:{type:'null'}
}, ['id','duration']);
const food = record({
  nutrition:integer(0,2147483647), saturation:{type:'number'}, can_always_eat:flag, eat_seconds:{type:'number',exclusiveMinimum:0},
  using_converts_to:{anyOf:[record({id}),{type:'null'}]},
  effects:{type:'array',maxItems:16,items:record({effect, probability:{type:'number',minimum:0,maximum:1}},['effect'])}
}, ['nutrition','saturation']);

// 仅锁定给出的组件。每项使用库存有效值的完整结构，不能把原型编码代入差量。
export const eatingComponentsSchema = {
  ...record({
    'minecraft:food':food,
    'minecraft:max_stack_size':integer(1,99),
    'minecraft:rarity':{enum:['common','uncommon','rare','epic']},
    'minecraft:repair_cost':integer(0,2147483647),
    'minecraft:enchantment_glint_override':flag,
    'minecraft:enchantments':record({
      levels:{type:'array',maxItems:256,uniqueItems:true,items:record({id,level:integer(0,255)})},showInTooltip:flag
    }),
    'minecraft:attribute_modifiers':record({modifiers:{const:[]},showInTooltip:flag}),
    'minecraft:lore':record({lines:{const:[]},styledLines:{const:[]}})
  }, []),
  minProperties:1
};

import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').EquipmentSlotName} Name */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {{kind:'transfer'|'swap',from:number,to:number,count:number,source:StackState,target:StackState,goal:boolean}} EquipmentStep */
/** @typedef {{name:Name|null,item:string|null,from:number|null,to:number|null,displacedTo:number|null,selection:number|null,steps:EquipmentStep[],reason:string|null}} EquipmentPlan */

const armorMaterials=['leather','chainmail','iron','golden','diamond','netherite'];
/** @type {Map<string,Name>} */const wearable=new Map();
for(const material of armorMaterials)for(const [suffix,slot] of /** @type {const} */([['helmet','head'],['chestplate','torso'],['leggings','legs'],['boots','feet']]))
  wearable.set('minecraft:'+material+'_'+suffix,slot);
for(const name of ['turtle_helmet','carved_pumpkin','skeleton_skull','wither_skeleton_skull','zombie_head','player_head','creeper_head','dragon_head','piglin_head'])wearable.set('minecraft:'+name,'head');
wearable.set('minecraft:elytra','torso');wearable.set('minecraft:shield','off');
const empty=Object.freeze({stack:null,count:0});

/** Java 1.21.1 的玩家盔甲槽使用 LivingEntity.getEquipmentSlotForItem，主副手为普通容量槽。
 * @param {string} id @returns {Name} */
export function naturalEquipmentSlot(id){return wearable.get(id)??'main';}
/** @param {Name} name @param {number|null} selected */
export function equipmentIndex(name,selected){
  return name==='main'?(selected===null?null:36+selected):{off:45,head:5,torso:6,legs:7,feet:8}[name];
}
/** 主手所在快捷栏是普通库存槽，从副手换入时，专用装备访问权应绑定副手槽。
 * @param {EquipmentPlan} plan @param {number} index */
export function equipmentTransactionSlot(plan,index){
  return plan.name==='main'&&plan.from===45?45:index;
}
/** @param {Name} name @param {Stack} stack */
export function canWear(name,stack){return name==='main'||name==='off'||naturalEquipmentSlot(stack.id)===name;}
/** @param {Name} name @param {Stack} stack @param {number} mode @param {(id:string)=>boolean|null} preventsArmorChange */
export function removalReason(name,stack,mode,preventsArmorChange){
  if(name==='main'||name==='off'||mode===1)return null;
  const encoded=stack.components.find(entry=>entry.type==='minecraft:enchantments');
  if(!encoded)return null;
  const levels=/** @type {{levels:readonly {id:string,level:number}[]}} */(encoded.value).levels;
  let missing=false;
  for(const entry of levels){
    const effect=preventsArmorChange(entry.id);
    if(effect===true)return 'bindingArmor';
    if(effect===null)missing=true;
  }
  return missing?'equipmentRulesUnavailable':null;
}

/** @param {'equip'|'unequip'} kind @param {import('../contracts/inventory-transaction.js').EquipmentRequest} input @param {Snapshot} before
 * @param {number|null} selected @param {(name:Name,item:Stack)=>string|null} removal @returns {EquipmentPlan} */
export function planEquipment(kind,input,before,selected,removal){
  const requested=input.item?(input.item.includes(':')?input.item:'minecraft:'+input.item):null;
  /** @type {EquipmentPlan} */const plan={name:input.equipmentSlot??(requested?naturalEquipmentSlot(requested):null),item:requested,
    from:kind==='equip'?input.from??null:null,to:kind==='unequip'?input.to??null:null,displacedTo:null,selection:null,steps:[],reason:null};
  /** @param {string} reason */const fail=reason=>{plan.reason=reason;return plan;};
  if(before.windowId!==0)return fail('externalWindowActive');
  if(before.lastFullSequence===null||before.stateId===null)return fail('inventoryUnavailable');
  /** @param {number} index */const slot=index=>inventoryStackState(before.slots[index]);
  /** @param {Stack} stack @param {number} count @param {Set<number>} excluded */
  function storage(stack,count,excluded){
    const capacity=Math.min(99,inventoryMaxStackSize(stack));
    let vacant=null;
    for(let index=9;index<=44;index++){
      if(excluded.has(index))continue;
      const candidate=slot(index);
      if(candidate.stack&&sameInventoryItem(candidate.stack,stack)&&candidate.count+count<=capacity)return index;
      if(!candidate.stack&&vacant===null)vacant=index;
    }
    return vacant;
  }
  try{
    if(inventoryStackState(before.cursor).count)return fail('cursorOccupied');
    if(kind==='equip'){
      if(plan.from===null){
        if(!requested||!plan.name)return fail('sourceEmpty');
        const equipped=equipmentIndex(plan.name,selected);
        const indices=Array.from({length:36},(_,i)=>i+9);
        if(equipped!==null&&!indices.includes(equipped))indices.push(equipped);
        const matches=indices.filter(index=>slot(index).stack?.id===requested);
        if(!matches.length)return fail('equipmentItemNotFound');
        const first=slot(matches[0]);
        if(matches.some(index=>!sameInventoryItem(first.stack,slot(index).stack)))return fail('ambiguousEquipment');
        plan.from=equipped!==null&&matches.includes(equipped)?equipped:matches[0];
      }
      const source=slot(plan.from);if(!source.stack)return fail('sourceEmpty');
      if(requested&&source.stack.id!==requested)return fail('itemMismatch');
      plan.item=source.stack.id;plan.name??=naturalEquipmentSlot(plan.item);
      if(!canWear(plan.name,source.stack))return fail('wrongEquipmentSlot');
      if(plan.name==='main'&&plan.from>=36&&plan.from<=44){plan.to=plan.from;plan.selection=plan.from-36;return plan;}
      const targetIndex=equipmentIndex(plan.name,selected);if(targetIndex===null)return fail('selectionUnknown');
      plan.to=targetIndex;
      const target=slot(targetIndex), hand=plan.name==='main'||plan.name==='off';
      if(target.stack&&sameInventoryItem(target.stack,source.stack))return plan;
      const count=hand?source.count:1;
      if(source.count>Math.min(99,inventoryMaxStackSize(source.stack)))return fail('sourceStackTooLarge');
      if(target.stack){
        if(target.count>(hand?Math.min(99,inventoryMaxStackSize(target.stack)):1))return fail('sourceStackTooLarge');
        const reason=removal(plan.name,target.stack);if(reason)return fail(reason);
        if(source.count===count){
          plan.displacedTo=plan.from;
          plan.steps.push({kind:'swap',from:plan.from,to:plan.to,count,source,target,goal:true});return plan;
        }
        const reserve=storage(target.stack,target.count,new Set([plan.from,plan.to]));
        if(reserve===null)return fail('noEquipmentStorage');
        plan.displacedTo=reserve;
        plan.steps.push({kind:'transfer',from:plan.to,to:reserve,count:target.count,source:target,target:slot(reserve),goal:false});
      }
      plan.steps.push({kind:'transfer',from:plan.from,to:plan.to,count,source,target:empty,goal:true});return plan;
    }
    if(!plan.name)return fail('wrongEquipmentSlot');
    plan.from=equipmentIndex(plan.name,selected);if(plan.from===null)return fail('selectionUnknown');
    const source=slot(plan.from);
    if(!source.stack)return requested?fail('itemMismatch'):plan;
    if(requested&&source.stack.id!==requested)return fail('itemMismatch');
    plan.item=source.stack.id;
    const capacity=Math.min(99,inventoryMaxStackSize(source.stack));
    if(source.count>(plan.name==='main'||plan.name==='off'?capacity:1))return fail('sourceStackTooLarge');
    const reason=removal(plan.name,source.stack);if(reason)return fail(reason);
    const single=plan.to??storage(source.stack,source.count,new Set([plan.from]));
    const targets=single===null?Array.from({length:36},(_,i)=>9+i):[single];
    /** @type {EquipmentStep[]} */const steps=[];
    let remaining=source.count;
    for(const to of targets){
      if(to===plan.from)continue;
      const target=slot(to);
      if(target.stack&&!sameInventoryItem(target.stack,source.stack))continue;
      const count=Math.min(remaining,capacity-target.count);
      if(count<=0)continue;
      steps.push({kind:'transfer',from:plan.from,to,count,source:{stack:source.stack,count:remaining},target,goal:true});
      remaining-=count;
      if(remaining===0)break;
    }
    if(remaining>0)return fail('noEquipmentStorage');
    plan.to=single;plan.steps=steps;
    return plan;
  }catch{return fail('itemStackUnavailable');}
}

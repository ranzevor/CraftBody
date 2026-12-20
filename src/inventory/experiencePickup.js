import { noPickup } from '../contracts/pickup.js';
import { inventoryStackState, sameInventoryItem } from './inventoryItem.js';
import { pickupInventoryReady, playerSource } from './pickup.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {Readonly<{level:number,progress:number,totalReported:number}>} Experience */
/** @typedef {(id:string)=>unknown} RepairEffects */

/** @param {number} level */
function levelSize(level){
  return level<15?7+2*level:level<30?37+5*(level-15):112+9*(level-30);
}

/** 当前级的进度以 Float 传输，跨级换算也会产生舍入。只有能区分相邻整数时才报告点数。
 * @param {Experience} value */
function points(value){
  if(!value.progress)return 0;
  const size=levelSize(value.level),raw=value.progress*size,rounded=Math.round(raw);
  const tolerance=size*2**-21;
  return tolerance<0.5&&rounded<size&&Math.abs(raw-rounded)<=tolerance?rounded:null;
}

/** @param {Experience|null} value */
function valid(value){
  return value!==null&&Number.isInteger(value.level)&&value.level>=0&&levelSize(value.level)<=2147483647&&
    Number.isInteger(value.totalReported)&&value.totalReported>=0&&value.totalReported<=2147483647&&
    value.progress>=0&&value.progress<1&&Math.fround(value.progress)===value.progress;
}

/** totalExperience 的基线不必等于由等级还原的累计值。只比较两次读数的增量。
 * @param {Experience} start @param {Experience} end @param {number} limit */
function gained(start,end,limit){
  const delta=end.totalReported-start.totalReported;
  if(delta<0||delta>limit||end.level<start.level||end.level-start.level>delta)return null;
  if(!delta)return start.level===end.level&&start.progress===end.progress?0:null;
  const first=points(start),last=points(end);
  if(first===null||last===null){
    // 非整点进度只接受可逐步复现的原版 Float 加法和跨级换算。
    const f=Math.fround;
    let level=start.level,progress=f(start.progress+f(f(delta)/f(levelSize(level))));
    if(progress===start.progress)return null;
    while(progress>=1&&level<end.level){
      const remaining=f(f(progress-1)*f(levelSize(level)));
      level++;
      progress=f(remaining/f(levelSize(level)));
    }
    return level===end.level&&progress===end.progress?delta:null;
  }
  let amount=last-first,level=start.level;
  for(const boundary of [15,30,end.level]){
    const next=Math.min(boundary,end.level);
    if(next<=level)continue;
    amount+=(next-level)*(levelSize(level)+levelSize(next-1))/2;
    level=next;
  }
  return amount===delta?delta:null;
}

/** null 表示不参与修补，undefined 表示无法确认该装备的修补规则。
 * @param {Stack|null} stack @param {RepairEffects} effects */
function repairableDamage(stack,effects){
  if(!stack||stack.count!==1||stack.components.some(c=>c.type==='minecraft:unbreakable'))return null;
  const enchantments=/** @type {{levels?:readonly {id:string,level:number}[]}|undefined} */(
    stack.components.find(c=>c.type==='minecraft:enchantments')?.value);
  const maximum=stack.components.find(c=>c.type==='minecraft:max_damage')?.value;
  const damage=stack.components.find(c=>c.type==='minecraft:damage')?.value;
  if(!enchantments||maximum===undefined)return null;
  if(!Array.isArray(enchantments.levels)||typeof maximum!=='number'||!Number.isInteger(maximum)||maximum<=0||
     typeof damage!=='number'||!Number.isInteger(damage)||damage<0||damage>maximum)return undefined;
  let active=false;
  for(const {id,level} of enchantments.levels){
    if(!Number.isInteger(level)||level<1||level>255)return undefined;
    const entries=effects(id);
    if(entries===null)continue;
    if(active||!Array.isArray(entries)||entries.length!==1||entries[0]?.requirements!=null||
       entries[0]?.effect?.type!=='minecraft:multiply'||entries[0].effect.factor!==2)return undefined;
    active=true;
  }
  return active?damage:null;
}

/** @param {Stack} stack */
const withoutDamage=stack=>({...stack,components:stack.components.filter(c=>c.type!=='minecraft:damage')});

/** 只核对装备中的同一件物品。原版修补每点可修两点，修满时的奇数尾差逐件向下取整。
 * @param {Snapshot} before @param {Snapshot} state @param {number} selected @param {number} after
 * @param {RepairEffects} effects */
function repairs(before,state,selected,after,effects){
  let restored=0,cost=0,remaining=false;
  for(const slot of [5,6,7,8,36+selected,45]){
    const a=inventoryStackState(before.slots[slot]).stack,b=inventoryStackState(state.slots[slot]).stack;
    const prior=repairableDamage(a,effects),now=a===b?prior:repairableDamage(b,effects);
    if(prior===undefined||now===undefined)return null;
    if(prior===null&&now===null)continue;
    if(!a||!b||prior===null||now===null||now>prior||!playerSource(before,slot)||!playerSource(state,slot)||
       a!==b&&!sameInventoryItem(withoutDamage(a),withoutDamage(b)))return null;
    remaining||=now>0;
    if(prior===now)continue;
    const source=state.slots[slot]?.source,amount=prior-now;
    if(!source||source.sequence<=after||now>0&&amount%2)return null;
    restored+=amount;
    cost+=Math.floor(amount/2);
  }
  return {restored,cost,remaining};
}

/** 本人吸收由 collect 确认。球值只用于核对后续经验和耐久，不直接充当所得。
 * @param {Snapshot} before @param {Experience|null} initial @param {number|null} selected @param {number} floor
 * @param {import('../contracts/pickup.js').PickupUnit} [unit] @param {RepairEffects} [repairWithXpEffects] */
export function createExperiencePickup(before,initial,selected,floor,unit='points',repairWithXpEffects=()=>undefined){
  let failed=!Number.isSafeInteger(floor)||floor<before.lastSequence||!pickupInventoryReady(before);
  let mixed=false,confirmedCount=0,expected=0,firstCollect=0,lastCollect=floor;
  let restored=0,spent=0;
  let previous=before,previousXp=initial,lastXpSequence=-1;
  /** @type {Map<number,{incarnation:number,value:number,sequence:number}>} */const sources=new Map();

  /** 叠合的经验球可在不同线序以同一实体多次被吸收。
   * @param {Event} event @param {Entity} row @param {boolean} target */
  function collect(event,row,target){
    if(failed)return;
    if(!Number.isSafeInteger(event.sequence)||event.sequence<=Math.max(lastCollect,lastXpSequence,previous.lastSequence)||
       event.count!==1||!Number.isSafeInteger(event.entityId)||event.entityId!==row.entityId||
       row.type.name!=='minecraft:experience_orb'||row.wireTypeId!==38||row.type.typeId!==row.wireTypeId||
       !Number.isSafeInteger(row.lastSequence)||row.lastSequence<1||row.lastSequence>=event.sequence||
       !Number.isSafeInteger(row.incarnation)||row.incarnation<1||row.experience===null||!Number.isInteger(row.experience)||
       row.experience<1||row.experience>32767){failed=true;return;}
    lastCollect=event.sequence;
    if(!target){mixed=true;return;}
    const prior=sources.get(row.entityId);
    if(prior&&(prior.incarnation!==row.incarnation||prior.value!==row.experience||prior.sequence>row.lastSequence)){
      failed=true;return;
    }
    sources.set(row.entityId,{incarnation:row.incarnation,value:row.experience,sequence:row.lastSequence});
    firstCollect||=event.sequence;
    confirmedCount++;
    expected+=row.experience;
  }

  /** @param {Snapshot} state @param {Experience|null} experience @param {number|null} current
   * @param {number} [experienceSequence] @returns {import('./pickup.js').PickupReading} */
  function read(state,experience,current,experienceSequence=-1){
    const facts={...noPickup,confirmedCount,storedCount:confirmedCount?null:0};
    const unknown=()=>({facts,pending:false,conflict:failed||unit!=='orbs'});
    if(!pickupInventoryReady(state,previous))failed=true;
    if(failed)return unknown();
    if(current!==selected||selected===null||!Number.isInteger(selected)||selected<0||selected>8)mixed=true;
    const changed=experience?.level!==previousXp?.level||experience?.progress!==previousXp?.progress||
      experience?.totalReported!==previousXp?.totalReported;
    // 同一读数可以反复查询。新变化必须晚于前次已归约的库存、经验和吸收输入。
    const previousSequence=Math.max(lastXpSequence,lastCollect,previous.lastSequence);
    if(!Number.isSafeInteger(experienceSequence)||experienceSequence<lastXpSequence||
       experienceSequence>floor&&experienceSequence===state.lastSequence||
       changed&&(experienceSequence<=previousSequence||!firstCollect||
       !experience||!valid(experience)||previousXp&&(!valid(previousXp)||gained(previousXp,experience,expected)===null)))mixed=true;
    const step=mixed||selected===null?null:repairs(previous,state,selected,previousSequence,repairWithXpEffects);
    if(!step||step.restored&&!firstCollect)mixed=true;
    previous=state;
    previousXp=experience;
    lastXpSequence=experienceSequence;
    if(mixed||!step)return unknown();
    if(!confirmedCount)return {facts,pending:false,conflict:false};
    restored+=step.restored;
    spent+=step.cost;
    const observed=experienceSequence>firstCollect&&valid(initial)&&valid(experience);
    const net=observed&&initial&&experience?gained(initial,experience,expected):null;
    if(spent>expected||observed&&net===null||net!==null&&net+spent>expected){
      mixed=true;return unknown();
    }
    if(spent===expected&&net===null){
      return {facts:{...facts,repairedCount:restored},pending:false,conflict:false};
    }
    if(!initial||!experience||net===null||net+spent!==expected||net>0&&step.remaining)
      return {facts,pending:unit!=='orbs',conflict:false};
    const a=points(initial),b=points(experience);
    return {facts:{confirmedCount,storedCount:net,levelBefore:initial.level,levelAfter:experience.level,
      xpBefore:b===null?null:a,xpAfter:a===null?null:b,repairedCount:restored},pending:false,conflict:false};
  }
  return Object.freeze({collect,read});
}

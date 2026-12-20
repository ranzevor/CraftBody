import { inventoryStackState, inventoryMaxStackSize, sameInventoryItem } from './inventoryItem.js';
import { noPickup } from '../contracts/pickup.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('../contracts/pickup.js').PickupFacts} Facts */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {Readonly<{facts:Facts,pending:boolean,conflict:boolean}>} PickupReading */
/** @typedef {ReadonlyMap<number,Readonly<{incarnation:number,stack:Stack|null}>>} Targets */
/** @typedef {{stack:Stack,added:number,expected:number,extra:number}} Group */
/** @typedef {{incarnation:number,group:Group,selected:boolean,sequence:number,
 * before:number,count:number,remaining:number|null}} Collection */

/** @param {Snapshot} state @param {Pick<Snapshot,'scope'|'generation'|'lastSequence'|'lastFullSequence'>} [before] */
export function pickupInventoryReady(state,before){
  if(state.layout.kind!=='player'||state.windowId!==0||state.windowRef!=null||state.stateId===null||
    !Number.isSafeInteger(state.lastSequence)||state.lastFullSequence===null||!Number.isSafeInteger(state.lastFullSequence)||
    state.lastFullSequence<=0||state.lastFullSequence>state.lastSequence||state.slots.length!==46||
    before&&(before.scope!==state.scope||before.generation!==state.generation||state.lastSequence<before.lastSequence||
      state.lastFullSequence<(before.lastFullSequence??0)))return false;
  try{
    if(inventoryStackState(state.cursor).count)return false;
    for(const slot of state.slots)inventoryStackState(slot);
    return true;
  }catch{return false;}
}

/** @param {Entity} entity @returns {Stack|null} */
export function droppedItem(entity){
  if(entity.type.name!=='minecraft:item')return null;
  const entry=entity.metadata.find(row=>row.key===8);
  const item=/** @type {Stack|null} */(entry?.value);
  if(entry?.type!=='item_stack'||!item||typeof item.id!=='string'||item.id==='minecraft:air'||
     !Array.isArray(item.components)||!Number.isSafeInteger(item.count)||item.count<=0||item.count>99)return null;
  return item;
}

/** 空副手不作自动存入位置。已有同组件堆按剩余容量计算。
 * @param {Snapshot} state @param {Stack} stack */
export function pickupCapacity(state,stack){
  let available=0;
  const limit=inventoryMaxStackSize(stack);
  for(let i=9;i<=45;i++){
    const current=inventoryStackState(state.slots[i]);
    if(!current.stack){if(i!==45)available+=limit;}
    else if(sameInventoryItem(stack,current.stack))available+=Math.max(0,limit-current.count);
  }
  return available;
}

/** 原始库存 -2 的槽号已经转换为玩家窗口槽号。
 * @param {Snapshot} state @param {number} index */
export function playerSource(state,index){
  const source=state.slots[index]?.source;
  return state.layout.kind==='player'&&state.windowId===0&&state.windowRef==null&&state.lastFullSequence!==null&&
    !!source&&source.slot===index&&Number.isSafeInteger(source.sequence)&&source.sequence>0&&
    source.sequence<=state.lastSequence&&
    (source.kind==='windowItems'?source.windowId===0&&source.sequence===state.lastFullSequence:
      source.kind==='setSlot'&&(source.windowId===0||source.windowId===-2)&&source.sequence>=state.lastFullSequence);
}

/** collect 可能携带吸附前的整堆数量。只有原实体后续的物品元数据才能说明剩余件数。
 * @param {Collection} source @param {Entity} row */
function remainder(source,row){
  const entry=row.metadata.find(field=>field.key===8);
  if(!entry||!Number.isSafeInteger(entry.sequence)||entry.sequence<=0||entry.sequence>row.lastSequence)return false;
  if(entry.sequence<=source.sequence)return true;
  const stack=droppedItem(row);
  if(!stack||!sameInventoryItem(source.group.stack,stack))return false;
  if(source.remaining!==null)return source.remaining===stack.count;
  if(stack.count===source.before)return true;
  const taken=source.before-stack.count;
  if(taken<=0||source.count!==source.before&&source.count!==taken)return false;
  if(source.selected)source.group.expected-=source.count-taken;
  else source.group.extra-=source.count-taken;
  source.count=taken;
  source.remaining=stack.count;
  return true;
}

/** 同组件的多个目标只核对一次库存净增。额外来源参与核对，不计入指定目标。
 * @param {Snapshot} before @param {number} floor @param {Targets} targets @param {Stack} [expectedDrop] */
export function createItemPickup(before,floor,targets,expectedDrop){
  // 采集时掉落实体还没有生成，仍须从实际挖掘写出前开始核对同组件入包。
  /** @type {Group[]} */const groups=expectedDrop?[{stack:expectedDrop,expected:0,extra:0,added:0}]:[];
  for(const {stack} of targets.values()){
    if(stack&&!groups.some(g=>sameInventoryItem(g.stack,stack)))groups.push({stack,expected:0,extra:0,added:0});
  }
  /** @type {Map<number,Collection>} */const sources=new Map();
  /** @type {Set<number>} */const picked=new Set();
  /** @type {Map<number,number>} */const released=new Map();
  /** @type {number|undefined} */let worldRevision;
  let conflict=!pickupInventoryReady(before)||!Number.isSafeInteger(floor)||floor<before.lastSequence;
  let lastEvent=floor,previous=before;
  /** @param {Event} event @param {Entity} row @param {boolean} selected */
  function collect(event,row,selected){
    if(conflict)return;
    const stack=droppedItem(row),entry=row.metadata.find(field=>field.key===8);
    const target=targets.get(row.entityId);
    if(!stack||!entry||!Number.isSafeInteger(entry.sequence)||entry.sequence<=0||entry.sequence>row.lastSequence||
       !Number.isSafeInteger(event.count)||event.count<1||event.count>stack.count||
       !Number.isSafeInteger(event.sequence)||event.sequence<=lastEvent||row.entityId!==event.entityId||
       !Number.isSafeInteger(row.lastSequence)||row.lastSequence>=event.sequence||
       selected&&(!target||target.incarnation!==row.incarnation||!sameInventoryItem(target.stack,stack))){
      conflict=true;return;
    }
    lastEvent=event.sequence;
    const group=groups.find(g=>sameInventoryItem(g.stack,stack));
    if(!group)return;
    const old=sources.get(row.entityId);
    if(old&&old.incarnation===row.incarnation&&(old.group!==group||!remainder(old,row)||old.remaining!==stack.count)){
      conflict=true;return;
    }
    if(selected){
      picked.add(row.entityId);
      group.expected+=event.count;
    }else group.extra+=event.count;
    sources.set(row.entityId,{incarnation:row.incarnation,group,selected,
      sequence:event.sequence,before:stack.count,count:event.count,remaining:null});
  }
  /** 挖掘归还工具后，同一槽的空槽回执可以作为新掉落的入包起点。
   * 原有的同组件数量、实体和拾取回执保持不变。
   * @param {Snapshot} state @param {number} index */
  function returned(state,index){
    if(!expectedDrop||index<9||index>44||!pickupInventoryReady(state,previous)||
      !playerSource(state,index)||!playerSource(before,index))return;
    const slot=state.slots[index],original=inventoryStackState(before.slots[index]).stack;
    if(slot?.kind==='empty'&&slot.source.sequence>floor&&original&&!sameInventoryItem(original,expectedDrop))
      released.set(index,slot.source.sequence);
  }
  /** @param {Snapshot} state */
  function inventory(state){
    if(!pickupInventoryReady(state,previous))return false;
    for(const group of groups)group.added=0;
    for(let i=0;i<46;i++){
      if(state.slots[i]===before.slots[i]&&previous.slots[i]===before.slots[i])continue;
      const emptyAt=released.get(i),empty={stack:null,count:0};
      const start=emptyAt===undefined?inventoryStackState(before.slots[i]):empty;
      const prior=emptyAt!==undefined&&emptyAt>=previous.lastSequence?empty:inventoryStackState(previous.slots[i]);
      const next=inventoryStackState(state.slots[i]);
      if(!next.stack&&!prior.stack&&!start.stack)continue;
      const group=groups.find(g=>sameInventoryItem(g.stack,next.stack)||sameInventoryItem(g.stack,prior.stack)||
        sameInventoryItem(g.stack,start.stack));
      if(!group)continue;
      if(!sameInventoryItem(group.stack,next.stack)||start.stack&&!sameInventoryItem(group.stack,start.stack)||
         prior.stack&&!sameInventoryItem(group.stack,prior.stack)||next.count<prior.count)return false;
      if(next.count===start.count)continue;
      const source=state.slots[i]?.source;
      if(i<9||i===45&&!start.stack||!source||!playerSource(before,i)||!playerSource(state,i)||
        source.sequence<=(emptyAt??floor)||next.count!==prior.count&&source.sequence<=previous.lastSequence||
        next.count>inventoryMaxStackSize(group.stack))return false;
      group.added+=next.count-start.count;
    }
    previous=state;
    return true;
  }
  /** @param {Snapshot} state @param {Network|null} network @returns {PickupReading} */
  function read(state,network){
    const scope=before.scope,binding=network?.binding;
    worldRevision??=binding?.worldRevision;
    if(!network||!binding||binding.sessionRef!==scope.sessionRef||binding.epoch!==scope.epoch||
      binding.configurationEpoch!==scope.configurationEpoch||binding.dimensionEpoch!==scope.dimensionEpoch||
      binding.worldRevision!==worldRevision||!inventory(state))conflict=true;
    else for(const row of network.entities){
      const source=sources.get(row.entityId);
      if(source&&source.incarnation===row.incarnation&&!remainder(source,row))conflict=true;
    }
    // 槽位通知可以先于 collect 到达，两侧齐全前不能把未知件数写成零。
    const pending=!conflict&&groups.some(g=>g.added!==g.expected+g.extra);
    const total=groups.reduce((sum,g)=>sum+g.expected,0);
    const facts={...noPickup,confirmedCount:picked.size,storedCount:pending||conflict?null:total};
    return {facts,pending,conflict};
  }
  return Object.freeze({collect,read,returned});
}

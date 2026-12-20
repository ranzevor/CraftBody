import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { createItemPickup, droppedItem, pickupInventoryReady, playerSource } from './pickup.js';
import { verifiedDamage } from './eating.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Inventory */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {Readonly<{id:number,incarnation:number}>} Source */
/** @typedef {Readonly<{source:Source|null,item:string|null,count:number|null,storedCount:number|null,
 * pending:boolean,invalid:boolean}>} CatchStatus */

/** 仅在已确认咬钩且即将实际写出收竿时建立。来源绑定出生位置，飞向玩家时不再按距离淘汰。
 * @param {Inventory} before @param {number} sequence @param {Network} world @param {Point} point @param {number} [rodSlot] */
export function createFishingCatch(before,sequence,world,point,rodSlot){
  /** @type {Source|null} */let source=null;
  /** @type {Stack|null} */let loot=null;
  /** @type {{event:Event,row:Entity}[]} */const early=[];
  let spawnAt=sequence,previous=before,confirmed=0;
  let pickup=createItemPickup(before,sequence,new Map()),reading=pickup.read(before,world);
  let invalid=reading.conflict||world.lastSequence>sequence||![point.x,point.y,point.z].every(Number.isFinite);
  const rod=!invalid&&rodSlot!==undefined&&Number.isInteger(rodSlot)&&rodSlot>=36&&rodSlot<=45?
    inventoryStackState(before.slots[rodSlot]).stack:null;
  if(rodSlot!==undefined&&(rod?.id!=='minecraft:fishing_rod'||rod.count!==1))invalid=true;
  const damage=rod?.components.find(c=>c.type==='minecraft:damage')?.value;
  const maximum=rod?.components.find(c=>c.type==='minecraft:max_damage')?.value;
  const breaking=rodSlot!==undefined&&rodSlot<45&&typeof damage==='number'&&Number.isSafeInteger(damage)&&damage>=0&&
    damage+1===maximum&&!rod?.components.some(c=>c.type==='minecraft:unbreakable');
  /** @type {Inventory|null} */let emptied=null;
  let undisturbed=true;

  /** @param {Network|null} network */
  function sameWorld(network){
    const a=world.binding,b=network?.binding;
    return !!b&&a.sessionRef===b.sessionRef&&a.epoch===b.epoch&&a.configurationEpoch===b.configurationEpoch&&
      a.dimensionEpoch===b.dimensionEpoch&&a.worldRevision===b.worldRevision;
  }

  /** 原手磨损后可能与钓到的鱼竿同组件，仅将已确认的这一次耐久变化从入包核对中扣除。
   * @param {Inventory} state */
  function catchInventory(state){
    if(!rod||rodSlot===undefined||loot?.id!==rod.id||before.slots[rodSlot]===state.slots[rodSlot])return state;
    const current=inventoryStackState(state.slots[rodSlot]).stack;
    if(!current||!verifiedDamage(rod,current))return state;
    if(!playerSource(state,rodSlot)||(state.slots[rodSlot]?.source.sequence??0)<=sequence)invalid=true;
    const slots=state.slots.slice();slots[rodSlot]=before.slots[rodSlot];
    return {...state,slots};
  }

  /** 原竿和鱼获同组件时，只有独立空回包且没有其余槽位变化，才能区分耗尽的原物与随后所得。
   * @param {Source} target @param {Stack} stack @param {Network} network */
  function startPickup(target,stack,network){
    const sameRod=emptied&&sameInventoryItem(stack,rod);
    if(sameRod&&(!undisturbed||reading.pending||reading.facts.confirmedCount)){invalid=true;return;}
    const baseline=emptied&&undisturbed&&(emptied.lastSequence<=spawnAt||sameRod)?emptied:before;
    const floor=Math.max(baseline.lastSequence,spawnAt);
    pickup=createItemPickup(baseline,floor,new Map([[target.id,{incarnation:target.incarnation,stack}]]),stack);
    reading=pickup.read(baseline,world);
    if(rodSlot!==undefined&&emptied&&emptied!==baseline)pickup.returned(emptied,rodSlot);
    // 原实例元数据到达之前收到的旁物也要参与核对，其入包增量不能顶替钓获物。
    for(const {event,row:other} of early){
      if(sameInventoryItem(stack,droppedItem(other)))pickup.collect(event,other,false);
    }
    const latest=previous.lastSequence<baseline.lastSequence?baseline:previous;
    if(!reading.conflict&&(latest!==baseline||early.length))reading=pickup.read(catchInventory(latest),network);
    early.length=0;
    invalid||=reading.conflict;
  }

  /** 生成包可以先于物品元数据。第一次取得有效栈时仍从收竿前库存核对，禁止沿用出生前的增量。
   * @param {Entity} row @param {Network} network */
  function bind(row,network){
    if(!source||row.entityId!==source.id||row.incarnation!==source.incarnation||
       row.type.name!=='minecraft:item'||row.lastSequence<spawnAt){invalid=true;return;}
    const entry=row.metadata.find(field=>field.key===8);
    if(!entry&&!loot)return;
    const stack=droppedItem(row);
    if(!entry||!Number.isSafeInteger(entry.sequence)||entry.sequence<spawnAt||entry.sequence>row.lastSequence||
       !stack||stack.count>inventoryMaxStackSize(stack)){invalid=true;return;}
    if(loot){
      if(!sameInventoryItem(loot,stack)||!reading.facts.confirmedCount&&stack.count!==loot.count)invalid=true;
      return;
    }
    loot=stack;
    startPickup(source,stack,network);
  }

  /** @param {number} id @param {number} at @param {Network|null} network */
  function spawn(id,at,network){
    if(invalid||at<=sequence)return;
    if(!network||!sameWorld(network)){invalid=true;return;}
    const row=network.entities.find(entity=>entity.entityId===id);
    if(source?.id===id){invalid=true;return;}
    if(!row||row.type.name!=='minecraft:item')return;
    const p=row.targetPosition;
    if(!(Math.hypot(point.x-p.x,point.y-p.y,point.z-p.z)<=1))return;
    if(source||!Number.isSafeInteger(at)||row.lastSequence!==at||
       world.entities.some(old=>old.entityId===id&&old.incarnation===row.incarnation)){invalid=true;return;}
    source=Object.freeze({id,incarnation:row.incarnation});
    spawnAt=at;
    try{bind(row,network);}catch{invalid=true;}
  }

  /** @param {Inventory} state @param {Network|null} network @param {Event} [event] */
  function observe(state,network,event){
    if(invalid)return;
    if(!network||!sameWorld(network)){invalid=true;return;}
    try{
      if(breaking&&!emptied&&rodSlot!==undefined){
        undisturbed&&=state.slots.every((cell,i)=>i===rodSlot||cell===before.slots[i]||
          sameInventoryStackState(inventoryStackState(cell),inventoryStackState(before.slots[i])));
        const held=state.slots[rodSlot];
        if(held?.kind==='empty'){
          if(!pickupInventoryReady(state,previous)||!playerSource(before,rodSlot)||!playerSource(state,rodSlot)||
             held.source.sequence<=Math.max(sequence,previous.lastSequence)){invalid=true;return;}
          emptied=state;
          if(source&&loot&&sameInventoryItem(rod,loot))startPickup(source,loot,network);
          else pickup.returned(state,rodSlot);
        }else if(!sameInventoryStackState(inventoryStackState(before.slots[rodSlot]),inventoryStackState(held))){
          invalid=true;return;
        }
      }
      const target=source&&network.entities.find(row=>row.entityId===source?.id);
      if(target)bind(target,network);
      if(invalid)return;
      if(event&&event.sequence>sequence){
        const row=network.entities.find(e=>e.entityId===event.entityId);
        if(!row){invalid=true;return;}
        if(row.type.name==='minecraft:item'){
          const selected=row===target;
          if(selected&&!loot){invalid=true;return;}
          if(!loot)early.push({event,row});
          pickup.collect(event,row,selected);
        }
      }
      reading=pickup.read(catchInventory(state),network);
      invalid||=reading.conflict||!!loot&&(reading.facts.storedCount??0)>loot.count;
      if(!invalid&&loot&&!reading.pending&&reading.facts.storedCount)
        confirmed=Math.max(confirmed,reading.facts.storedCount);
      previous=state;
    }catch{invalid=true;}
  }

  /** @returns {CatchStatus} */
  function status(){
    const pending=!invalid&&(reading.pending||!!source&&!loot);
    return Object.freeze({source,item:loot?.id??null,count:loot?.count??null,
      storedCount:invalid||pending?null:reading.facts.storedCount,pending,invalid});
  }
  /** 同次收竿、原竿损耗与同源入包相互印证。分批拾取未收齐时保留此前已核实的件数。
   * @param {boolean} reeled @param {boolean} worn */
  function receipt(reeled,worn){
    const value=status();
    const storedCount=reeled&&worn?confirmed:0;
    return {item:value.item,storedCount,complete:storedCount>0&&value.count===storedCount&&value.storedCount===storedCount};
  }
  /** 只允许刚确认的鱼获进入原本空着的快捷栏槽，供还原选槽时复核，不用于交换其他物品。
   * @param {number} index @param {Inventory} state */
  function credited(index,state){
    const baseline=index===rodSlot?emptied:before;
    if(index<36||index>44||!loot||status().storedCount!==loot.count||!pickupInventoryReady(state,previous)||
      baseline?.slots[index]?.kind!=='empty'||!playerSource(state,index))return false;
    const current=inventoryStackState(state.slots[index]);
    return current.count===loot.count&&sameInventoryItem(current.stack,loot)&&
      sameInventoryStackState(current,inventoryStackState(previous.slots[index]));
  }
  return Object.freeze({spawn,observe,status,receipt,credited});
}

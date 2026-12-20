import { treatmentCost } from './treatmentItem.js';
import { createItemPickup, droppedItem } from './pickup.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */

/** 普通单掉落只绑定写出之后在目标格生成的一个实例。已有掉落、合堆和同号换代不能补记。
 * @param {Snapshot} before @param {number} floor @param {Network} first
 * @param {Point} target @param {Stack} expected @param {number} [main] */
export function trackGatherDrop(before,floor,first,target,expected,main){
  /** @type {Map<number,{incarnation:number,stack:Stack}>} */const targets=new Map();
  const receipts=createItemPickup(before,floor,targets,expected);
  const start=countMatchingInventory(before,expected);
  const breaking=main!==undefined&&main>=36&&main<=44&&
    treatmentCost(inventoryStackState(before.slots[main]).stack,null,true).broken===true;
  let reading=receipts.read(before,first),invalid=reading.conflict,seenAt=floor;
  /** @type {{id:number,incarnation:number}|null} */let source=null;
  /** @param {number} id @param {number} sequence @param {Network|null} network */
  function spawn(id,sequence,network){
    if(invalid||sequence<=floor)return;
    const row=network?.entities.find(e=>e.entityId===id);
    if(!row||row.type.name!=='minecraft:item')return;
    const p=row.targetPosition;
    if(Math.floor(p.x)!==target.x||Math.floor(p.y)!==target.y||Math.floor(p.z)!==target.z)return;
    if(!Number.isSafeInteger(sequence)||row.lastSequence!==sequence||source||
       first.entities.some(e=>e.entityId===id&&e.incarnation===row.incarnation)){invalid=true;return;}
    seenAt=sequence;
    source={id,incarnation:row.incarnation};
    targets.set(id,{incarnation:row.incarnation,stack:expected});
  }
  /** @param {Entity} row */
  function matches(row){
    const item=droppedItem(row);
    return row.entityId===source?.id&&row.incarnation===source.incarnation&&row.lastSequence>=seenAt&&
      item?.count===1&&sameInventoryItem(item,expected);
  }
  /** @param {Snapshot} state @param {Network|null} network @param {Event} [event] @param {readonly {slot:number,stack:Stack}[]} [returningTool] */
  function observe(state,network,event,returningTool=[]){
    if(invalid)return;
    if(event&&event.sequence>floor){
      const row=network?.entities.find(e=>e.entityId===event.entityId);
      if(!row){invalid=true;return;}
      if(row.type.name==='minecraft:item'){
        const selected=matches(row);
        if(row.entityId===source?.id&&!selected||!selected&&sameInventoryItem(droppedItem(row),expected)){
          invalid=true;return;
        }
        receipts.collect(event,row,selected);
      }
    }
    // 归还工具的多次点击之间，光标会短暂持有工具或被换下的物品。保留 collect，
    // 等库存事务证实光标清空后，再把所有同组件槽位与写出前基线对账。
    if(returningTool.length&&state.scope===before.scope&&state.generation===before.generation&&state.windowId===0&&
      state.layout.kind==='player'&&state.cursor?.kind==='resolved'&&
      !sameInventoryItem(inventoryStackState(state.cursor).stack,expected)){
      const cursor=inventoryStackState(state.cursor);
      if(returningTool.some(({stack})=>stack.count===cursor.count&&sameInventoryItem(stack,cursor.stack)))return;
    }
    // 只接受实际写出前所选主手的末点耐久与同代新空槽，物品直接被换成另一栈不能代替空槽。
    if(breaking)receipts.returned(state,main);
    for(const {slot} of returningTool)receipts.returned(state,slot);
    reading=receipts.read(state,network);
    if(reading.conflict||!reading.pending&&countMatchingInventory(state,expected)!==start+(reading.facts.storedCount??0))
      invalid=true;
    const row=network?.entities.find(e=>e.entityId===source?.id);
    if(row&&!reading.facts.confirmedCount&&(row.incarnation!==source?.incarnation||
       row.metadata.some(entry=>entry.key===8)&&!matches(row)))invalid=true;
  }
  function status(){
    const unknown=invalid||reading.pending;
    return {source,invalid,pending:reading.pending,storedCount:unknown?null:reading.facts.storedCount};
  }
  /** 只有同一实体、同一组件和实际增加一件的同一槽可用作原手恢复依据。
   * @param {number} slot @param {Snapshot} state */
  function credited(slot,state){
    if(invalid||reading.pending||reading.facts.storedCount!==1||state.scope!==before.scope||
      state.generation!==before.generation||state.windowId!==0||state.cursor?.kind!=='empty')return false;
    const old=inventoryStackState(before.slots[slot]),now=inventoryStackState(state.slots[slot]);
    return (!old.stack||sameInventoryItem(old.stack,expected))&&sameInventoryItem(now.stack,expected)&&
      now.count===old.count+1&&countMatchingInventory(state,expected)===start+1;
  }
  return Object.freeze({observe,spawn,status,credited});
}

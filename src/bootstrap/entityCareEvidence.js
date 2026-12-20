import { sameInventoryItem } from '../inventory/inventoryItem.js';

/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/entity-care.js').Kind} Kind */

/** 仅从已绑定的原实例读取服务端状态。未发出初始非默认值时，白色未剪毛、未装鞍、空框分别是原版默认值。
 * @param {Kind} kind @param {Entity} row */
function field(kind,row){
  const itemFrame=kind==='display';
  const value=row.metadata.find(m=>m.key===(itemFrame?8:17));
  const sequence=value?.sequence??0;
  if(itemFrame){
    if(!['minecraft:item_frame','minecraft:glow_item_frame'].includes(row.type.name)||value&&value.type!=='item_stack')return null;
    const stack=/** @type {Stack|null} */(value?.value??null);
    if(stack&&(stack.count!==1||!Array.isArray(stack.components)))return null;
    return {sequence,changed:!!stack,stack,color:0};
  }
  const baby=row.metadata.find(m=>m.key===16),health=row.metadata.find(m=>m.key===9);
  if(baby&&(baby.type!=='boolean'||baby.value!==false)||health&&(health.type!=='float'||
    typeof health.value!=='number'||!Number.isFinite(health.value)||health.value<=0))return null;
  if(kind==='equipment'){
    if(row.type.name!=='minecraft:pig'||value&&(value.type!=='boolean'||typeof value.value!=='boolean'))return null;
    return {sequence,changed:value?.value===true,stack:null,color:0};
  }
  if(row.type.name!=='minecraft:sheep'||value&&value.type!=='byte')return null;
  const bits=value?.value??0;
  if(typeof bits!=='number'||!Number.isInteger(bits)||bits<0||bits>31)return null;
  return {sequence,changed:!!(bits&16),stack:null,color:bits&15};
}

/** @param {Kind} kind @param {Entity} original */
export function entityChange(kind,original){
  const initial=field(kind,original);
  if(!initial)return {ok:/** @type {const} */(false),reason:'unsupported'};
  if(initial.changed)return {ok:/** @type {const} */(false),reason:kind==='care'?'sheared':kind==='equipment'?'saddled':'filled'};
  let invalid=false,confirmed=false;
  /** @param {Entity|null} row @param {number|null} floor @param {Stack|null} stack */
  function check(row,floor,stack){
    if(invalid)return false;
    if(!row||row.entityId!==original.entityId||row.incarnation!==original.incarnation||row.type.name!==original.type.name){
      invalid=true;return false;
    }
    const current=field(kind,row);
    if(!current||initial?.color!==current.color||current.sequence>row.lastSequence||
       current.changed&&(floor===null||current.sequence<=floor||current.stack&&!sameInventoryItem(current.stack,stack))||
       !current.changed&&(confirmed||current.sequence!==initial.sequence)){
      invalid=true;return false;
    }
    if(current.changed)confirmed=true;
    return true;
  }
  const changed=()=>confirmed&&!invalid;
  return {ok:/** @type {const} */(true),check,confirmed:changed,changed,rejected:()=>false};
}

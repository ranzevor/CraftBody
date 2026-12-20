import { inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { pickupInventoryReady, playerSource } from './pickup.js';
import { chooseHandItem } from './sustainedItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('./sustainedItem.js').SustainedChoice} Choice */
/** @typedef {'load'|'shoot'} Step */
/** @typedef {{slot:number,original:number,stack:Stack}} Ammo */
/** @typedef {{weapon:Stack|null,ammoSlot:number|null,ammunition:Stack|null,selection:Selection}} Changes */
/** @typedef {Readonly<{choice:Choice,loaded:boolean,arrow:Stack}>} Equipment */

export const bow='minecraft:bow',crossbow='minecraft:crossbow',trident='minecraft:trident',arrow='minecraft:arrow';
const arrows=new Set([arrow,'minecraft:spectral_arrow','minecraft:tipped_arrow']);
const projectiles='minecraft:charged_projectiles',damageKey='minecraft:damage';
const appearance=new Set(['minecraft:custom_name','minecraft:item_name','minecraft:lore','minecraft:custom_model_data',
  'minecraft:enchantment_glint_override','minecraft:hide_additional_tooltip','minecraft:hide_tooltip','minecraft:rarity']);
/** @type {WeakSet<Equipment>} */const selected=new WeakSet();
/** @type {WeakMap<object,{choice:Choice,changes:Changes}>} */const receipts=new WeakMap();

/** @param {Stack} stack @param {string} key */
const component=(stack,key)=>stack.components.find(c=>c.type===key)?.value;
/** @param {Snapshot} state @param {number} index */
const at=(state,index)=>inventoryStackState(state.slots[index]);
/** @param {Stack} stack @param {Stack} other */
const same=(stack,other)=>stack.count===other.count&&sameInventoryItem(stack,other);

/** @param {Stack} weapon */
function loadedItems(weapon){
  const value=component(weapon,projectiles);
  if(!value||typeof value!=='object'||Object.keys(value).length!==1)return null;
  const items=Reflect.get(value,'items');
  return Array.isArray(items)?/** @type {Stack[]} */(items):null;
}

/** @param {Stack} weapon @param {number} wear @param {boolean} loaded @param {Stack} ammo */
function transformed(weapon,wear,loaded,ammo){
  const damage=Number(component(weapon,damageKey)),limit=Number(component(weapon,'minecraft:max_damage'));
  if(damage+wear>=limit)return null;
  const components=weapon.components.map(c=>c.type===damageKey?{...c,value:damage+wear}:
    c.type===projectiles?{...c,value:{items:loaded?[{...ammo,count:1}]:[]}}:c);
  return {...weapon,components};
}

/** 普通箭的有效组件必须与本版本原型一致。弩中的子物品使用独立的网络差量，按完整有效组件比较。
 * @param {Stack} weapon @param {Stack} base @param {Stack} ammo */
function ordinary(weapon,base,ammo){
  const damage=component(weapon,damageKey),limit=component(base,'minecraft:max_damage');
  if(weapon.id!==base.id||weapon.count!==1||typeof limit!=='number'||typeof damage!=='number'||
    !Number.isSafeInteger(damage)||damage<0||damage>=limit-Number(weapon.id===trident))return false;
  const ids=new Set(weapon.components.map(c=>c.type));
  if(ids.size!==weapon.components.length||base.components.some(c=>!ids.has(c.type)))return false;
  if(weapon.id===crossbow){
    const items=loadedItems(weapon);
    if(!items||items.length>1||items.length&&(!items[0]||!same(items[0],ammo)))return false;
  }
  const normalized=(/** @type {Stack} */ stack)=>({...stack,components:stack.components.filter(c=>
    !appearance.has(c.type)&&c.type!==damageKey&&c.type!==projectiles)});
  return sameInventoryItem(normalized(weapon),normalized(base));
}

/** @param {{item:string,currentHand?:boolean,from?:number,loaded?:boolean}} input @param {Snapshot} before
 * @param {Selection} selection @param {Stack|null} base @param {Stack|null} ammo
 * @returns {{ok:true,equipment:Equipment}|{ok:false,reason:string}} */
export function chooseLauncher(input,before,selection,base,ammo){
  if(!base||base.id!==input.item||![bow,crossbow,trident].includes(base.id)||!ammo||ammo.id!==arrow||ammo.count!==1)
    return {ok:false,reason:'unsupportedItem'};
  const candidate=chooseHandItem({item:input.item,hand:'main',currentHand:input.currentHand,from:input.from},
    before,selection,stack=>ordinary(stack,base,ammo)&&
      (input.loaded===undefined||input.loaded===(loadedItems(stack)?.length===1)));
  if(!candidate.ok)return candidate;
  const choice=candidate.choice;
  const equipment=Object.freeze({choice,loaded:loadedItems(choice.stack)?.length===1,arrow:ammo});
  selected.add(equipment);
  return {ok:true,equipment};
}

// 主手持武器时先看副手。普通库存顺序是快捷栏、背包、盔甲，再到副手。
// 只有手中的烟花可先于背包箭被弩选中。不能把排在特殊箭后的普通箭当作实际弹药。
const order=[45,...Array.from({length:9},(_,i)=>36+i),...Array.from({length:27},(_,i)=>9+i),8,7,6,5];
/** @param {Snapshot} state @param {Equipment} equipment @param {number} [wanted]
 * @param {boolean} [planning] @returns {{ok:true,ammo:Ammo|null}|{ok:false,reason:string}} */
export function launcherAmmo(state,equipment,wanted,planning=false){
  if(!selected.has(equipment)||!pickupInventoryReady(state,equipment.choice.before))return {ok:false,reason:'equipmentChanged'};
  const {choice,loaded}=equipment,{slot,from,spare,stack}=choice;
  if(stack.id===trident||loaded)return wanted===undefined?{ok:true,ammo:null}:{ok:false,reason:'ammoMismatch'};
  if(planning&&state!==choice.before)return {ok:false,reason:'equipmentChanged'};
  for(const index of order){
    // 走近和换装前按实际交换顺序预检。装备后仍以新槽位的服务端读数为准。
    const original=index===slot?from:index===from?spare??slot:index===spare?slot:index;
    const atIndex=planning?original:index;
    const item=at(state,atIndex).stack;
    if(!item)continue;
    if(index===45&&stack.id===crossbow&&item.id==='minecraft:firework_rocket')return {ok:false,reason:'ammoMismatch'};
    if(!arrows.has(item.id))continue;
    if(original<9||wanted!==undefined&&wanted!==original||!playerSource(state,atIndex)||
      !sameInventoryItem(item,equipment.arrow)||item.count>64)return {ok:false,reason:'ammoMismatch'};
    return {ok:true,ammo:{slot:index,original,stack:item}};
  }
  return {ok:false,reason:'ammoMissing'};
}

/** @param {Stack|null} stack @param {Stack|null} expected @param {Stack} ammo */
function sameWeapon(stack,expected,ammo){
  if(!stack||!expected||stack.id!==crossbow||expected.id!==crossbow)
    return !stack||!expected?stack===expected:same(stack,expected);
  const items=loadedItems(stack),after=loadedItems(expected);
  if(!items||!after||items.length!==after.length||items.length>1||items.length&&(!items[0]||!same(items[0],ammo)))return false;
  const empty=(/** @type {Stack} */ item)=>({...item,components:item.components.filter(c=>c.type!==projectiles)});
  return same(empty(stack),empty(expected));
}

/** 一次操作只持有一件发射器。装填和发射分别在实际写入前开启观察，槽位先后顺序不影响确认。
 * @param {Equipment} equipment @param {Snapshot} ready @param {number} [wanted] */
export function createLauncherHand(equipment,ready,wanted){
  const {choice,arrow:ordinaryArrow}=equipment,{slot,from,spare,stack,before}=choice;
  if(!selected.has(equipment)||!pickupInventoryReady(ready,before)||!playerSource(ready,slot))
    return {ok:/** @type {const} */(false),reason:'equipmentChanged'};
  // 对照准备前的每一格，确保本次选中的武器没有被换成别处的同名物品。
  for(let i=0;i<46;i++){
    const origin=i===slot?from:i===from?spare??slot:i===spare?slot:i;
    if(origin===i&&before.slots[i]===ready.slots[i])continue;
    if(!sameInventoryStackState(at(before,origin),at(ready,i))||
      origin!==i&&(!playerSource(ready,i)||(ready.slots[i]?.source.sequence??0)<=before.lastSequence))
      return {ok:/** @type {const} */(false),reason:'equipmentChanged'};
  }
  const answer=launcherAmmo(ready,equipment,wanted);
  if(!answer.ok)return answer;
  const {ammo}=answer;
  const nextArrow=ammo&&ammo.stack.count>1?{...ammo.stack,count:ammo.stack.count-1}:null;
  /** @type {Stack|null} */let weapon=stack;
  /** @type {Stack|null} */let expected=stack;
  /** @type {Step|null} */let pending=null;
  let dirty=false,latest=ready,spent=false,wear=0,loaded=equipment.loaded,launched=false,revision=0;
  let weaponSeen=false,needsArrow=false,returned=false,handConflict=false;
  /** @type {'weapon'|'ammo'|null} */let partial=null;
  const watched=new Set([slot,from,spare,ammo?.slot]);
  if(choice.selection.source!=='initial'&&choice.selection.selected!==null)watched.add(36+choice.selection.selected);
  /** 普通拾取与武器无关。箭、优先副手烟花和同种武器的变更仍须核对。
   * @param {Stack|null} item @param {number} index */
  function relevant(item,index){
    return !!item&&(item.id===stack.id||ammo&&(arrows.has(item.id)||
      index===45&&stack.id===crossbow&&item.id==='minecraft:firework_rocket'));
  }
  /** 只保留上一份完整回包已确认、且未卷入本次冲突的一侧。同包移栈不能据此认领消耗。
   * @param {Snapshot} [state] */
  function invalidate(state){
    dirty=true;
    if(!partial)return false;
    if(!state||!pickupInventoryReady(state,latest)){partial=null;return false;}
    const id=partial==='weapon'?stack.id:arrow;
    for(let i=0;i<46;i++){
      if(state.slots[i]===latest.slots[i])continue;
      const old=at(latest,i),item=at(state,i);
      if((old.stack?.id===id||item.stack?.id===id)&&!sameInventoryStackState(old,item)){
        partial=null;break;
      }
    }
    return false;
  }
  /** @param {Snapshot} state */
  function observe(state){
    try{
      // 箭槽冲突可能先于主手变更。即使已停止结算，也要锁存同包或后续的换手，防止原值恢复后误停新弓。
      if(!handConflict&&(state.scope!==ready.scope||state.generation!==ready.generation||state.windowId!==0||
        !playerSource(state,slot)||!sameInventoryStackState(at(ready,slot),at(state,slot))))handConflict=true;
      if(dirty)return invalidate(state);
      if(!pickupInventoryReady(state,latest))return invalidate();
      for(let i=0;i<46;i++){
        if(state.slots[i]===latest.slots[i])continue;
        if(sameInventoryStackState(at(latest,i),at(state,i)))continue;
        const cell=state.slots[i],item=at(state,i).stack;
        if(!watched.has(i)&&!relevant(item,i)&&!relevant(at(latest,i).stack,i))continue;
        if(!pending||!cell||cell.source.sequence<=latest.lastSequence||!playerSource(state,i))return invalidate(state);
        if(i===slot){
          if(weaponSeen||!sameWeapon(item,expected,ordinaryArrow))return invalidate(state);
          weaponSeen=true;weapon=item;
          if(pending==='shoot')wear=1;
        }else if(ammo&&i===ammo.slot){
          if(!needsArrow||spent||!sameWeapon(item,nextArrow,ordinaryArrow))return invalidate(state);
          spent=true;
        }else return invalidate(state);
        revision=Math.max(revision,cell.source.sequence);
      }
      latest=state;
      if(pending&&weaponSeen&&(!needsArrow||spent)){
        loaded=pending==='load';launched=pending==='shoot';
        pending=null;
      }
      partial=pending&&weaponSeen?'weapon':pending&&needsArrow&&spent?'ammo':null;
      return true;
    }catch{handConflict=true;return invalidate();}
  }
  /** @param {Step} phase @param {Snapshot} state */
  function canBegin(phase,state){
    if(!observe(state)||pending||launched||!weapon)return false;
    return phase==='load'?stack.id===crossbow&&!loaded&&!!ammo:
      stack.id===crossbow?loaded:stack.id===trident||!!ammo;
  }
  /** @param {Step} phase @param {Snapshot} state */
  function begin(phase,state){
    if(!canBegin(phase,state))return false;
    expected=stack.id===trident?null:transformed(stack,Number(phase==='shoot'),phase==='load',ordinaryArrow);
    needsArrow=phase==='load'||stack.id===bow;
    pending=phase;weaponSeen=false;
    return true;
  }
  /** 编码或最后写入守卫已明确拒绝时，本轮不会再有合法的槽位回包。 */
  function notWritten(){
    if(pending&&!weaponSeen&&(!needsArrow||!spent)){pending=null;needsArrow=false;}
    else if(pending)invalidate();
  }
  function status(){
    const changed=!!pending&&!weaponSeen;
    // 完成两项确认后，后续冲突会使换装凭据失效，但不能抹除已经结清的消耗。
    const unknownWeapon=dirty&&!launched&&partial!=='weapon';
    const unknownAmmo=dirty&&!launched&&!(spent&&loaded)&&partial!=='ammo';
    return {dirty,pending,wear:unknownWeapon||pending==='shoot'&&!weaponSeen?null:wear,revision,weapon,
      loaded:stack.id!==crossbow||dirty&&partial!=='weapon'||changed?null:pending?pending==='load':loaded,
      used:unknownAmmo?null:spent||stack.id===trident&&launched?1:needsArrow&&pending||stack.id===trident&&pending?null:0,
      issued:launched};
  }
  /** 已确认的新物品、损耗和箭槽共同构成还原凭据。切槽取消后须重新确认原武器所在主手。
   * @param {Selection} selection */
  function receipt(selection){
    if(dirty||pending||returned||selection.scope!==ready.scope||selection.selected!==slot-36||
      selection.source==='uncertain'||selection.source==='initial')return null;
    returned=true;
    const token=Object.freeze({});
    receipts.set(token,{choice,changes:{weapon,selection,ammoSlot:ammo&&spent?ammo.slot:null,ammunition:nextArrow}});
    return token;
  }
  /** 即使其他格已冲突，仍可核对是否为正在使用的那件原武器，只用于取消。
   * @param {Snapshot} state */
  function canStop(state){
    if(state.scope!==ready.scope||state.generation!==ready.generation||state.windowId!==0||
      !playerSource(state,slot)||handConflict||weaponSeen||launched)return false;
    const item=at(state,slot).stack;
    return !!item&&same(item,stack);
  }
  return {ok:/** @type {const} */(true),ammo,observe,canBegin,begin,notWritten,status,receipt,canStop};
}

/** 还原只能消费原准备对象签发的一次凭据。
 * @param {object} proof @param {object} choice @returns {Changes|null} */
export function takeLauncherChanges(proof,choice){
  const claim=receipts.get(proof);
  if(!claim||claim.choice!==choice)return null;
  receipts.delete(proof);
  return claim.changes;
}

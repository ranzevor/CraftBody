import { equipmentIndex } from './equipment.js';
import { inventoryStackState, sameInventoryItem, countMatchingInventory as totalCount } from './inventoryItem.js';
import { fullAppleConfirmed, isGoldenApple, isSoupFood } from '../contracts/eating.js';
import { goldenEffects, hasFoodEffect, returnsSoupBowl, sameEatingEntity } from './eating.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/player-inventory.js').PlayerInventorySnapshot} Inventory */
/** @typedef {import('../contracts/player-effects.js').PlayerEffectsSnapshot} Effects */
/** @typedef {Readonly<{inventory:Inventory,windows:import('../contracts/inventory-window.js').WindowSnapshot|null,
 * health:import('../contracts/player-state.js').ServerHealthInput|null,sequence:number,effects?:Effects,completedUseSequence?:number,completionUnbound?:boolean}>} EatingView */
/** @typedef {Readonly<{hand:'main'|'off',slot?:number,stack:Stack,nutrition:number,canAlwaysEat?:boolean,bowl?:Stack,
 * golden?:import('./eating.js').GoldenFood,allowWhenFull?:boolean}>} Serving */
/** @typedef {Readonly<{inventoryConfirmed:boolean,foodConfirmed:boolean,foodBefore:number|null,foodAfter:number|null,
 * reason:string|null,useCompleted?:boolean,effectsConfirmed?:boolean}>} Facts */

/** @param {Facts|null|undefined} facts */
export function servingConfirmed(facts){
  return !!facts&&facts.reason===null&&facts.inventoryConfirmed&&(facts.foodConfirmed||fullAppleConfirmed(facts))&&
    (facts.useCompleted===undefined&&facts.effectsConfirmed===undefined||facts.useCompleted===true&&facts.effectsConfirmed===true);
}

/** 用同一连接的收包线序限定每一份，避免把发送前的库存或健康输入归给本次使用。
 * @param {EatingView} before @param {Serving} serving */
export function createEatingSettlement(before,{hand,slot:preparedSlot,stack,nutrition,canAlwaysEat=false,bowl,golden,allowWhenFull=false}){
  const slot=preparedSlot??equipmentIndex(hand,before.inventory.selected);
  const foodBefore=before.health&&before.health.sequence>0&&before.health.sequence<=before.sequence&&
    Number.isInteger(before.health.food)&&before.health.food>=0&&before.health.food<=20?before.health.food:null;
  const expected=foodBefore===null?null:Math.min(20,foodBefore+nutrition);
  let total=0,bowls=0,latest=before.sequence,inventoryConfirmed=false,foodConfirmed=false,releasable=false;
  /** @type {number|null} */let foodAfter=null;
  /** @type {string|null} */let reason=null;
  /** @type {readonly import('./eating.js').FoodEffect[]} */let required=[];
  /** @type {Map<string,number>} */const added=new Map();
  let completedAt=0,effectsConfirmed=false,effectsChanged=false;

  /** @param {EatingView} view */
  function scopeError({inventory,windows,sequence,effects}){
    if(!windows||!sameEatingEntity(before.inventory.scope,inventory.scope)||!sameEatingEntity(inventory.scope,windows.scope)||
      windows.generation!==before.windows?.generation)return 'stale';
    if(golden&&(!effects||!sameEatingEntity(inventory.scope,effects.scope)||effects.lastSequence>sequence))return 'stale';
    if(windows.window!==null||inventory.externalWindowId!==null)return 'externalWindowActive';
    if(inventory.lastFullSequence===null||inventory.stateId===null||inventory.lastSequence>sequence||windows.lastSequence>sequence)return 'inventoryUnavailable';
    if(slot===null||equipmentIndex(hand,inventory.selected)!==slot)return 'handChanged';
    return null;
  }

  /** @param {Inventory} inventory */
  function originalHand(inventory){
    if(slot===null)return false;
    const held=inventoryStackState(inventory.slots[slot]);
    return held.count===stack.count&&sameInventoryItem(held.stack,stack);
  }

  function prepare(){
    const invalid=scopeError(before);
    if(invalid)return invalid;
    if(foodBefore===null)return 'foodUnavailable';
    if(!Number.isInteger(nutrition)||nutrition<=0||nutrition>2147483647-foodBefore)return 'unsupportedFood';
    if(foodBefore===20&&!(allowWhenFull&&golden&&isGoldenApple(stack.id)&&canAlwaysEat))return canAlwaysEat?'fullFoodUnverifiable':'foodFull';
    try{
      if(inventoryStackState(before.inventory.cursor).count)return 'cursorOccupied';
      if(!originalHand(before.inventory))return 'handChanged';
      if(bowl?!returnsSoupBowl(stack,bowl):isSoupFood(stack.id))return 'foodConversionUnsupported';
      if(golden||isGoldenApple(stack.id)){
        if(!golden||!before.effects||!canAlwaysEat)return 'foodEffectsUnsupported';
        const effects=goldenEffects(stack,golden);
        if(!effects||nutrition!==/** @type {{nutrition:number}} */(golden.food).nutrition)return 'foodEffectsUnsupported';
        if(hasFoodEffect(effects,before.effects))return 'foodEffectsActive';
        required=effects;
      }
      total=totalCount(before.inventory,stack);
      if(bowl)bowls=totalCount(before.inventory,bowl);
      releasable=true;
      return null;
    }catch{return 'itemStackUnavailable';}
  }
  reason=prepare();
  let watchInventory=reason===null,watchFood=reason===null;

  /** @returns {Facts} */
  function snapshot(){return Object.freeze({inventoryConfirmed,foodConfirmed,foodBefore,foodAfter,reason,
    ...(golden?{useCompleted:completedAt>0,effectsConfirmed}:{})});}

  /** 完成事件由服务端先发。每个新效果只按其原始线序核对一次，本地倒计时不能作为第二份证据。
   * @param {Effects} effects */
  function observeEffects(effects){
    for(const {id,amplifier,duration} of required){
      const row=effects.effects.find(entry=>entry.effect===id),seen=added.get(id);
      if(!row){if(seen!==undefined)return false;continue;}
      // 两种原版金苹果新施加的效果均显示粒子和图标，新增包带 blend 位。
      if(!completedAt||row.sequence<=completedAt||row.sequence>effects.lastSequence||
        row.rawAmplifier!==amplifier||row.flags!==14)return false;
      if(seen!==undefined){
        if(seen!==row.sequence||row.durationTicks<1||row.durationTicks>duration)return false;
      }else{
        if(row.sequence<=latest||row.durationTicks!==duration)return false;
        added.set(id,row.sequence);
      }
    }
    effectsConfirmed=added.size===required.length;
    return true;
  }

  /** @param {string} failure */
  function invalidate(failure){
    reason??=failure;
    watchFood=watchInventory=releasable=false;
    return snapshot();
  }

  /** 即使饥饿值异常也可停止原手的食用，换手、换物或消耗后不可重新取得释放资格。
   * @param {EatingView} view */
  function canRelease(view){
    if(!releasable||view.sequence<latest)return false;
    if(view.completedUseSequence===view.sequence&&view.sequence>before.sequence){releasable=false;return false;}
    try{releasable=!scopeError(view)&&originalHand(view.inventory);}
    catch{releasable=false;}
    return releasable;
  }

  /** @param {Inventory} inventory */
  function observeInventory(inventory){
    if(slot===null)return 'handChanged';
    const current=inventory.slots[slot];
    let delta;
    try{
      const held=inventoryStackState(current);
      if(bowl){
        if(held.count!==1)return 'handChanged';
        if(sameInventoryItem(held.stack,bowl))delta=1;
        else if(sameInventoryItem(held.stack,stack))delta=0;
        else return 'handChanged';
      }else{
        delta=stack.count-held.count;
        if(delta<0||delta>1||held.count>0&&!sameInventoryItem(held.stack,stack))return 'handChanged';
      }
    }catch{return 'handChanged';}
    if(!watchInventory)return null;
    if(inventoryStackState(inventory.cursor).count)return 'cursorOccupied';
    if(totalCount(inventory,stack)!==total-delta)return 'inventoryChanged';
    if(bowl&&totalCount(inventory,bowl)!==bowls+delta)return 'inventoryChanged';
    if(delta===0)return inventoryConfirmed?'inventoryChanged':null;
    const source=current?.source;
    if(!source||source.slot!==slot||![0,-2].includes(source.windowId)||
      source.sequence<=before.sequence||source.sequence>inventory.lastSequence)return 'inventoryChanged';
    inventoryConfirmed=true;
    return null;
  }

  /** 归约期间仅复核已经观察到的扣减。原物品回到其他槽后，即使再被移走也不能恢复确认。
   * @param {EatingView} view */
  function review(view){
    const inventory=view.inventory;
    if(!inventoryConfirmed||inventory.lastSequence<=latest||inventory.lastSequence>view.sequence||
      !sameEatingEntity(before.inventory.scope,inventory.scope))return null;
    /** @type {string|null} */let failure;
    try{failure=observeInventory(inventory);}
    catch{failure='itemStackUnavailable';}
    if(failure){
      inventoryConfirmed=false;
      invalidate(failure);
    }
    return failure;
  }

  /** @param {EatingView} view */
  function observe(view){
    if(inventoryConfirmed&&(golden?servingConfirmed(snapshot()):foodConfirmed)){
      review(view);
      return snapshot();
    }
    if(view.sequence<latest){
      // 换连接会从较小的线序重新开始，不能当作同一连接的重复回调。
      if(!sameEatingEntity(before.inventory.scope,view.inventory.scope))return invalidate('stale');
      return snapshot();
    }
    canRelease(view);
    if(!watchInventory&&!watchFood)return snapshot();
    const invalid=scopeError(view);
    if(invalid)return invalidate(invalid);
    const {health,inventory,sequence,effects,completedUseSequence}=view;
    // 单侧冲突后继续核对另一侧。即使库存已无法结算，换物仍须终止后续归因。
    if(inventory.lastSequence>latest){
      /** @type {string|null} */let failure=null;
      try{failure=observeInventory(inventory);}
      catch{failure='itemStackUnavailable';}
      if(failure){
        inventoryConfirmed=watchInventory=false;
        if(failure==='handChanged')return invalidate(failure);
        reason??=failure;
      }
    }
    if(watchFood&&health&&health.sequence>latest&&health.sequence<=sequence){
      if(!Number.isInteger(health.food)||health.food<0||health.food>20){
        foodConfirmed=watchFood=false;
        reason??='foodUnavailable';
      }else{
        foodAfter=health.food;
        if(foodAfter!==expected&&(foodConfirmed||foodAfter!==foodBefore)){
          watchFood=false;
          reason??='foodChanged';
        }
        // 同值健康包不能证明满饥饿时已进食，也不能替代本人完成使用事件。
        foodConfirmed=foodBefore!==20&&foodAfter===expected;
      }
    }
    if(golden&&effects){
      // 事件 9 本身不携带扣料或健康值，连同此回调首次读到的旧变化也不能认作本次食用。
      if(completedUseSequence===sequence&&sequence>latest){
        if(view.completionUnbound||completedAt||inventoryConfirmed||foodConfirmed)effectsChanged=true;
        else completedAt=sequence;
      }
      if(effectsChanged||!observeEffects(effects)){
        effectsChanged=true;effectsConfirmed=false;
        reason??='foodEffectsChanged';
      }
    }
    latest=sequence;
    return snapshot();
  }
  return Object.freeze({snapshot,observe,review,canRelease});
}

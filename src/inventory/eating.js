import { inventoryStackState, inventoryMaxStackSize, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { sameHotbarSelection } from './playerInventory.js';
import { equipmentIndex } from './equipment.js';
import { wearPerHit } from '../contracts/combat.js';
import { takeLauncherChanges, bow, crossbow, trident } from './rangedHand.js';
import { isGoldenApple as goldenApple, isSoupFood } from '../contracts/eating.js';

/** @typedef {import('../contracts/eating.js').EatRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../contracts/inventory-transaction.js').EquipmentRequest} Equipment */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/player-effects.js').PlayerEffectsSnapshot} Effects */
/** @typedef {Readonly<{id:string,food:unknown}>} GoldenFood */
/** @typedef {GoldenFood & Readonly<{effects:Effects}>} GoldenSelection */
/** @typedef {Readonly<{id:string,amplifier:number,duration:number}>} FoodEffect */
/** @typedef {Readonly<{stack:Stack,hand:'main'|'off',from:number,slot:number,spare:number|null,before:Snapshot,selection:Selection,
 * nutrition:number,saturation:number,eatSeconds:number,canAlwaysEat:boolean,expectedCount?:number,bowl?:Stack,golden?:GoldenFood,allowWhenFull?:boolean}>} FoodChoice */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts} FoodPorts */

// 仅分派普通食用行为。紫颂果、蜂蜜瓶、不祥之瓶和迷之炖菜等还有独立于 food 组件的行为。
const ordinary = new Set([
  'apple','bread','porkchop','cooked_porkchop',
  'cod','salmon','tropical_fish','pufferfish','cooked_cod','cooked_salmon','cookie','melon_slice','dried_kelp',
  'beef','cooked_beef','chicken','cooked_chicken','rotten_flesh','spider_eye','carrot','potato','baked_potato',
  'poisonous_potato','golden_carrot','pumpkin_pie','rabbit','cooked_rabbit','mutton','cooked_mutton',
  'beetroot','sweet_berries','glow_berries'
].map(name=>'minecraft:'+name));
const hotbar = Array.from({length:9},(_,i)=>36+i);
const bag = Array.from({length:27},(_,i)=>9+i);
const empty = Object.freeze({stack:null,count:0});

/** 只核对已指定金苹果对应的有效 food，不接受缺项、额外效果或改变概率的差量。
 * @param {Stack} stack @param {GoldenFood} prototype @returns {readonly FoodEffect[]|null} */
export function goldenEffects(stack,prototype){
  if(!goldenApple(stack.id)||prototype.id!==stack.id)return null;
  const components=stack.components.filter(entry=>entry.type==='minecraft:food');
  if(!sameInventoryItem({...stack,components},{...stack,components:[{type:'minecraft:food',value:prototype.food}]}))return null;
  const food=/** @type {{can_always_eat?:boolean,using_converts_to?:unknown,effects?:{effect:FoodEffect,probability?:number}[]}|null} */(prototype.food);
  if(!food?.can_always_eat||food.using_converts_to!=null||!food.effects?.length)return null;
  const expected=[];
  for(const {effect,probability=1} of food.effects){
    if(probability!==1||!effect?.id||!Number.isInteger(effect.duration)||effect.duration<=0)return null;
    expected.push({id:effect.id,amplifier:effect.amplifier??0,duration:effect.duration});
  }
  return expected;
}

/** @param {Snapshot['scope']} a @param {Snapshot['scope']} b */
export function sameEatingEntity(a,b){
  return a.sessionRef===b.sessionRef&&a.epoch===b.epoch&&a.configurationEpoch===b.configurationEpoch&&
    a.dimensionEpoch===b.dimensionEpoch&&a.entityRevision===b.entityRevision;
}

/** 已有同类效果可合并或隐藏本份效果。即使本地倒计时归零，也须等服务端明确移除。
 * @param {readonly FoodEffect[]} expected @param {Effects} current */
export function hasFoodEffect(expected,current){
  return current.effects.some(row=>expected.some(required=>required.id===row.effect));
}

/** @param {Context} context */
export function eatingStopReason(context){
  if(context.signal.aborted)return context.signal.reason==='deadline'?'expired':'cancelled';
  return context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':null;
}

/** @param {Snapshot} snapshot @param {number} index */
function at(snapshot,index){return inventoryStackState(snapshot.slots[index]);}

/** 不能把指定来源与手中另一叠同组件物品合堆，收纳袋也不能参与普通互换。
 * @param {Snapshot} before @param {Stack} food @param {readonly number[]} indices @param {Stack} [bowl] */
function stagingSlot(before,food,indices,bowl){
  return indices.find(index=>!at(before,index).stack)??indices.find(index=>{
    const other=at(before,index).stack;
    return other&&other.id!=='minecraft:bundle'&&!sameInventoryItem(other,food)&&
      (!bowl||!sameInventoryItem(other,bowl))&&other.count<=Math.min(99,inventoryMaxStackSize(other));
  })??null;
}

/** @typedef {{choice:FoodChoice,available:number}} Group */
/** 每种名称只能取一个有效组件组合。最后一份可以把饥饿值补满，此前每份都要留出缺口。
 * @param {Map<string,Group[]>} foods @param {Group} first @param {number} remaining @param {number} gap */
function canFinishCount(foods,first,remaining,gap){
  if(gap<remaining)return false;
  // 下标是余下的份数，分别记录留出或已经分配最后一份时的最低营养值。
  const cost=Array.from({length:remaining+1},()=>[Infinity,Infinity]);
  cost[0][0]=0;
  for(const [id,variants] of foods){
    const fixed=id===first.choice.stack.id;
    for(let n=remaining;n>0;n--){
      for(const group of fixed?[first]:variants){
        const max=Math.min(n,group.available-Number(fixed));
        for(let take=1;take<=max;take++){
          const [normal,last]=cost[n-take],value=group.choice.nutrition*take;
          cost[n][0]=Math.min(cost[n][0],normal+value);
          cost[n][1]=Math.min(cost[n][1],last+value,normal+value-group.choice.nutrition);
        }
      }
    }
    if(cost[remaining][1]<gap)return true;
  }
  return false;
}

/** @param {Request} input @param {FoodChoice[]} choices @param {number} food */
function firstServing(input,choices,food){
  /** @type {Map<string,Group[]>} */const foods=new Map();
  /** @type {Group[]} */const ordered=[];
  for(const choice of choices){
    const variants=foods.get(choice.stack.id)??[];
    let group=variants.find(entry=>sameInventoryItem(entry.choice.stack,choice.stack));
    if(!group){
      group={choice,available:0};ordered.push(group);
      variants.push(group);foods.set(choice.stack.id,variants);
    }
    group.available+=choice.stack.count;
  }
  for(const {choice,available} of ordered){
    const needed=input.targetFood===undefined?input.count??1:Math.ceil((input.targetFood-food)/choice.nutrition);
    if(available>=needed&&food+(needed-1)*choice.nutrition<20)return choice;
  }
  if(foods.size>1){
    for(const group of ordered){
      if(input.targetFood!==undefined){
        let gain=0;
        for(const [id,variants] of foods){
          gain+=id===group.choice.stack.id?group.available*group.choice.nutrition:
            Math.max(...variants.map(v=>v.available*v.choice.nutrition));
        }
        if(food+gain>=input.targetFood)return group.choice;
      }else if(canFinishCount(foods,group,(input.count??1)-1,20-food-group.choice.nutrition))return group.choice;
    }
  }
  return choices[0];
}

/** 单份汤必须在原手转换为完整的单件默认碗。不能把其他消耗品或同名自定义容器计作它。
 * @param {Stack} stack @param {Stack} bowl */
export function returnsSoupBowl(stack,bowl){
  if(!isSoupFood(stack.id)||stack.count!==1||bowl.id!=='minecraft:bowl'||bowl.count!==1||
    stack.components.find(c=>c.type==='minecraft:max_stack_size')?.value!==1)return false;
  const food=/** @type {{using_converts_to?:Stack}|undefined} */(stack.components.find(c=>c.type==='minecraft:food')?.value);
  const item=food?.using_converts_to;
  return item?.count===1&&Array.isArray(item.components)&&sameInventoryItem(item,bowl);
}

/** 读取差量已经生效的物品。缺失 food 也可能是服务端明确删除了该组件。
 * @param {Stack} stack @param {number} food @param {Stack} [bowl] @param {GoldenSelection} [golden] @param {boolean} [allowWhenFull] */
function properties(stack,food,bowl,golden,allowWhenFull=false){
  const value=/** @type {{nutrition:number,saturation:number,eat_seconds?:number,can_always_eat?:boolean,
   * effects?:unknown[],using_converts_to?:unknown}|undefined} */(stack.components.find(c=>c.type==='minecraft:food')?.value);
  const soup=isSoupFood(stack.id);
  if(!value||!soup&&!goldenApple(stack.id)&&!ordinary.has(stack.id))return 'unsupportedFood';
  if(goldenApple(stack.id)){
    if(!golden)return 'foodEffectsUnsupported';
    const expected=goldenEffects(stack,golden);
    if(!expected)return 'foodEffectsUnsupported';
    if(hasFoodEffect(expected,golden.effects))return 'foodEffectsActive';
  }else if(value.effects!==undefined&&(!Array.isArray(value.effects)||value.effects.length))return 'foodEffectsUnsupported';
  if(soup?(!bowl||!returnsSoupBowl(stack,bowl)):value.using_converts_to!=null)return 'foodConversionUnsupported';
  const {nutrition,saturation,eat_seconds:eatSeconds=Math.fround(1.6),can_always_eat:canAlwaysEat=false}=value;
  if(!Number.isInteger(nutrition)||nutrition<=0||nutrition>2147483647-food||!Number.isFinite(saturation)||saturation<0||
    !Number.isFinite(eatSeconds)||eatSeconds<=0||typeof canAlwaysEat!=='boolean')return 'unsupportedFood';
  if(food===20&&!(allowWhenFull&&golden&&canAlwaysEat))return canAlwaysEat?'fullFoodUnverifiable':'foodFull';
  return {nutrition,saturation,eatSeconds,canAlwaysEat,...(soup?{bowl}:{}),...(allowWhenFull?{allowWhenFull}:{}),
    ...(golden?{golden:Object.freeze({id:golden.id,food:golden.food})}:{})};
}

/** 备餐用与实际进食相同的有效组件判断，普通食物不含容器转换或附加效果。
 * @param {Stack} stack */
export function ordinaryNutrition(stack){
  const profile=properties(stack,0);
  return typeof profile==='string'?null:profile.nutrition;
}

/** @param {Request} input @param {Snapshot} before @param {Selection} selection @param {number} food
 * @param {ReadonlyMap<string,Stack>} [used] @param {Stack} [defaultBowl] @param {GoldenSelection} [golden]
 * @returns {{ok:true,choice:FoodChoice}|{ok:false,reason:string}} */
export function chooseFood(input,before,selection,food,used,defaultBowl,golden){
  if(before.windowId!==0||before.layout.kind!=='player')return {ok:false,reason:'externalWindowActive'};
  if(before.lastFullSequence===null||before.stateId===null)return {ok:false,reason:'inventoryUnavailable'};
  if(!Number.isInteger(food)||food<0||food>20)return {ok:false,reason:'foodUnavailable'};
  if(selection.scope!==before.scope)return {ok:false,reason:'selectionUnknown'};
  const main=equipmentIndex('main',selection.source==='uncertain'?null:selection.selected);
  if(main===null&&input.hand==='main')return {ok:false,reason:'selectionUnknown'};
  const item=input.item&&!input.item.includes(':')?'minecraft:'+input.item:input.item;
  const bowl=isSoupFood(item)?defaultBowl:undefined;
  const apple=item&&goldenApple(item)&&item===golden?.id?golden:undefined;
  const allowWhenFull=input.allowWhenFull===true&&!!apple&&(input.count??1)===1&&input.targetFood===undefined;
  if(apple&&(!apple.effects||!sameEatingEntity(before.scope,apple.effects.scope)))return {ok:false,reason:'stale'};
  const constraints=Object.entries(input.components??{}).map(([type,value])=>{
    const food=/** @type {{using_converts_to?:{id:string}}} */(value);
    if(type==='minecraft:food'&&defaultBowl&&food?.using_converts_to?.id===defaultBowl.id){
      return {type,value:{...food,using_converts_to:defaultBowl}};
    }
    return {type,value};
  });
  const preference=main===null?[45]:input.hand==='off'?[45,main]:input.hand==='main'?[main,...hotbar,45]:[main,45];
  const slots=input.from===undefined?new Set([...preference,...hotbar,...bag]):[input.from];
  let reason='foodNotFound';
  /** @type {FoodChoice[]} */const choices=[];
  try{
    if(inventoryStackState(before.cursor).count)return {ok:false,reason:'cursorOccupied'};
    // 结算要核对整个玩家存储区的同组件净变化，选装前就必须可读。
    for(let index=9;index<=45;index++)at(before,index);
    for(const from of slots){
      if(!Number.isInteger(from)||from<9||from>45)continue;
      const {stack}=at(before,from);
      if(!stack||item&&stack.id!==item)continue;
      const previous=used?.get(stack.id);
      if(previous&&!sameInventoryItem(previous,stack)||constraints.length&&!sameInventoryItem(
        {...stack,components:stack.components.filter(c=>Object.hasOwn(input.components??{},c.type))},{...stack,components:constraints})){
        if(reason==='foodNotFound')reason='foodComponentsMismatch';
        continue;
      }
      const facts=properties(stack,food,bowl,apple,allowWhenFull);
      if(typeof facts==='string'){
        if(item||input.from!==undefined||facts!=='unsupportedFood')reason=facts;
        continue;
      }
      /** @type {FoodChoice['hand'][]} */
      const hands=input.hand?[input.hand]:from===45||main===null?['off']:['main','off'];
      for(const hand of hands){
        let slot=hand==='off'?45:hotbar.includes(from)?from:main;
        if(slot===null)return {ok:false,reason:'selectionUnknown'};
        let spare=null;
        const held=at(before,slot).stack;
        if(slot!==from&&hand==='main'&&(held?.id==='minecraft:bundle'||sameInventoryItem(held,stack)||bowl&&sameInventoryItem(held,bowl))){
          slot=stagingSlot(before,stack,hotbar,bowl)??slot;
        }
        const target=at(before,slot).stack;
        if(target?.id==='minecraft:bundle'||bowl&&sameInventoryItem(target,bowl))continue;
        if(slot!==from&&sameInventoryItem(target,stack)){
          spare=stagingSlot(before,stack,hand==='main'?bag:[...bag,...hotbar],bowl);
          if(spare===null)continue;
        }
        const choice=Object.freeze({stack,hand,from,slot,spare,before,selection,...facts});
        if(input.from!==undefined||input.targetFood===undefined&&(input.count??1)===1)return {ok:true,choice};
        choices.push(choice);
        break;
      }
      reason='foodSourceConflict';
    }
    return choices.length?{ok:true,choice:firstServing(input,choices,food)}:{ok:false,reason};
  }catch{return {ok:false,reason:'itemStackUnavailable'};}
}

/** 只有同一件可损耗工具的 damage 精确增加 1，才能替换暂存的原物品证据。
 * @param {Stack} stack @param {Stack} next */
export function verifiedDamage(stack,next){return damageChange(stack,next,1);}

/** 累计磨损须与已逐次核实的普通武器命中数完全相符。
 * @param {Stack} stack @param {Stack} next @param {number} hits */
export function verifiedMeleeWear(stack,next,hits){
  const cost=wearPerHit(stack.id);
  return !!cost&&Number.isSafeInteger(hits)&&hits>0&&damageChange(stack,next,hits*cost);
}

/** 举盾期间可多次磨损。每次只接受同一外观和有效组件的原盾，损耗不能倒退或达到破损值。
 * @param {Stack} stack @param {Stack} next */
export function verifiedShieldWear(stack,next){
  if(stack.id!=='minecraft:shield')return false;
  const before=stack.components.find(c=>c.type==='minecraft:damage')?.value;
  const after=next.components.find(c=>c.type==='minecraft:damage')?.value;
  return typeof before==='number'&&typeof after==='number'&&Number.isSafeInteger(after)&&after>before&&
    damageChange(stack,next,after-before);
}

/** @param {Stack} stack @param {Stack} next @param {number} amount */
function damageChange(stack,next,amount){
  const before=stack.components.find(c=>c.type==='minecraft:damage')?.value;
  const limit=stack.components.find(c=>c.type==='minecraft:max_damage')?.value;
  if(stack.count!==1||next.count!==1||typeof before!=='number'||typeof limit!=='number'||
    !Number.isInteger(before)||!Number.isInteger(limit)||before<0||before+amount>=limit||
    stack.components.some(c=>c.type==='minecraft:unbreakable'))return false;
  const components=stack.components.map(c=>c.type==='minecraft:damage'?{...c,value:before+amount}:c);
  return sameInventoryItem({...stack,components},next);
}

/** 在同一父动作内暂换装备。只有原物品、手、窗口及归还位置仍可核对时才能还原。
 * @param {Pick<FoodChoice,'stack'|'hand'|'from'|'slot'|'spare'|'before'|'selection'|'bowl'>} choice @param {FoodPorts} ports @param {Context} context @param {()=>boolean} [canEquip]
 * @returns {Promise<{ok:true,needsRestore:boolean,
 * restore:(consumed:number,verifiedRemaining?:Stack,credited?:(index:number,state:Snapshot)=>boolean,hits?:number)=>Promise<string|null>,
 * restoreLauncher?:(owner:Context,proof:object,corrected?:boolean)=>Promise<string|null>,
 * restoreAfterCast?:(owner:Context,consumed:number,verifiedRemaining?:Stack)=>Promise<string|null>}|{ok:false,reason:string,unknown:boolean,handStatus?:'changed'|'unknown'}>} */
export async function prepareHand(choice,ports,context,canEquip=()=>true){
  const {before,selection,from,slot,hand,spare,stack,bowl}=choice;
  // 初始 0 只是待同步的本地值。主动选槽可以建立新主手，但不能据此反推旧主手。
  const previous=selection.source==='server'||selection.source==='sent'?selection.selected:null;
  const original=at(before,slot),source=at(before,from);
  let active=selection,selected=false,parked=false,moved=false,closed=false;
  /** @type {Stack|null} */let verifiedLauncher=null;
  /** @type {((index:number,state:Snapshot)=>boolean)|undefined} */let received;
  const expected=new Map([[slot,original],[from,source]]);
  if(spare!==null)expected.set(spare,at(before,spare));
  if(hand==='main'&&previous!==null)expected.set(36+previous,at(before,36+previous));
  function current(){return !eatingStopReason(context)&&canEquip()&&matches();}
  function matches(){
    const state=ports.snapshot();
    return state.scope===before.scope&&state.scope.sessionRef===context.sessionRef&&state.scope.epoch===context.epoch&&
      state.scope.dimensionEpoch===context.dimensionEpoch&&state.generation===before.generation&&state.windowId===0&&
      state.lastFullSequence!==null&&state.stateId!==null&&(hand==='off'||sameHotbarSelection(active,ports.selection()))&&inventoryStackState(state.cursor).count===0&&
      [...expected].every(([index,value])=>sameInventoryStackState(at(state,index),value)||
        closed&&selected&&previous!==null&&
        (index===36+previous&&index!==from&&index!==slot&&index!==spare||
          stack.id==='minecraft:fishing_rod'&&from===slot&&index===slot&&value.count===0&&!moved&&!parked)&&
        received?.(index,state)===true);
  }
  /** @param {'equip'|'unequip'} kind @param {Equipment} input @param {number} start @param {number} end */
  async function exchange(kind,input,start,end){
    if(!current())return 'equipmentChanged';
    const action=await ports.changeEquipment(kind,input,context);
    if(action.outcome!=='achieved')return action.outcome==='unknown'?'unknown':'equipmentFailed';
    const a=expected.get(start)??empty,b=expected.get(end)??empty;
    expected.set(start,b);expected.set(end,a);
    // 准备阶段先登记已完成的交换，再复核停止信号，避免中断时丢失换装事实。
    return closed&&!current()?'equipmentChanged':null;
  }
  /** @param {number} consumed @param {Stack} [verifiedRemaining]
   * @param {(index:number,state:Snapshot)=>boolean} [credited] @param {number} [hits] @returns {Promise<string|null>} */
  async function restore(consumed,verifiedRemaining,credited,hits){
    if(closed||!Number.isInteger(consumed)||consumed<0||consumed>stack.count)return 'restoreFailed';
    closed=true;received=credited;
    if(verifiedRemaining!==undefined){
      try{
        const matches=verifiedLauncher?verifiedLauncher===verifiedRemaining:
          hits!==undefined?verifiedMeleeWear(stack,verifiedRemaining,hits):
          stack.id==='minecraft:shield'?verifiedShieldWear(stack,verifiedRemaining):verifiedDamage(stack,verifiedRemaining);
        if(consumed!==0||bowl||!matches)return 'restoreFailed';
      }
      catch{return 'restoreFailed';}
    }
    if(!selected&&!parked&&!moved)return null;
    const remaining=stack.count-consumed,held=remaining?{stack:verifiedRemaining??stack,count:remaining}:bowl?{stack:bowl,count:1}:empty;
    if(moved||from===slot)expected.set(slot,held);
    try{
      if(!current())return 'restoreFailed';
      if(moved){
        const displaced=expected.get(from)?.stack;
        if(displaced){
          if(await exchange('equip',{equipmentSlot:hand,from,item:displaced.id},from,slot))return 'restoreFailed';
        }else if(held.stack){
          const reason=from===45?await exchange('equip',{equipmentSlot:'off',from:slot,item:held.stack.id},slot,from):
            await exchange('unequip',{equipmentSlot:hand,to:from,item:held.stack.id},slot,from);
          if(reason)return 'restoreFailed';
        }
      }
      if(parked&&spare!==null&&await exchange('equip',{equipmentSlot:hand,from:spare,item:stack.id},spare,slot))return 'restoreFailed';
      if(selected){
        if(!current())return 'restoreFailed';
        if(previous===null)return 'selectionUnknown';
        const result=await ports.selectHotbar(previous,context,current);
        active=ports.selection();
        if(result.status!=='selected'||active.selected!==previous||!current())return 'restoreFailed';
      }
      return null;
    }catch{return 'restoreFailed';}
  }
  /** @param {Context} owner @param {boolean} [corrected] */
  function canResume(owner,corrected=false){
    return !closed&&context.sessionRef===owner.sessionRef&&context.epoch===owner.epoch&&
      context.dimensionEpoch===owner.dimensionEpoch&&context.executionGeneration+Number(corrected)===owner.executionGeneration&&
      context.authorizationScope.botRef===owner.authorizationScope.botRef&&
      owner.authorizationScope.permissions.includes('itemUse')&&!eatingStopReason(owner);
  }
  /** 只有逐项核对过的武器状态与箭槽净变化可用于还原。箭原先在主手时也可能被换到武器来源槽。
   * @param {Context} owner @param {object} proof @param {boolean} [corrected] */
  async function restoreLauncher(owner,proof,corrected=false){
    if(!canResume(owner,corrected)||hand!=='main'||![bow,crossbow,trident].includes(stack.id))return 'restoreFailed';
    const change=takeLauncherChanges(proof,choice);
    if(!change||!sameHotbarSelection(change.selection,ports.selection()))return 'restoreFailed';
    const {ammoSlot,ammunition,weapon}=change;
    // 同维度位置校正之后只接受新操作重新核实的原封未动的蓄力装备，不续用旧操作或跨代认领消耗。
    if(corrected&&(ammoSlot!==null||!weapon||!sameInventoryItem(stack,weapon)||stack.count!==weapon.count||
       !owner.authorizationScope.permissions.includes('equipment')||!owner.authorizationScope.permissions.includes('window')))
      return 'restoreFailed';
    if(ammoSlot!==null&&expected.has(ammoSlot)){
      const old=expected.get(ammoSlot);
      if(!old||!old.stack||old.stack.id!=='minecraft:arrow'||old.count!==(ammunition?.count??0)+1||
        ammunition&&!sameInventoryItem(old.stack,ammunition))return 'restoreFailed';
      expected.set(ammoSlot,ammunition?{stack:ammunition,count:ammunition.count}:empty);
    }
    context=owner;active=change.selection;verifiedLauncher=weapon;
    return restore(weapon?0:1,weapon??undefined);
  }
  /** 单次抛竿会把选装保留至原浮漂收回。归还只用本次收竿上下文，原动作不能续期。
   * @param {Context} owner @param {number} consumed @param {Stack} [verifiedRemaining] */
  async function restoreAfterCast(owner,consumed,verifiedRemaining){
    if(stack.id!=='minecraft:fishing_rod'||!canResume(owner))return 'restoreFailed';
    context=owner;
    return restore(consumed,verifiedRemaining);
  }
  /** @param {string} reason @param {boolean} [unknown] */
  async function failed(reason,unknown=false){
    const stopped=eatingStopReason(context);
    const recovery=stopped||unknown?null:await restore(0);
    /** @type {'changed'|'unknown'|undefined} */let handStatus;
    if(recovery==='selectionUnknown')handStatus='unknown';
    else if(stopped&&(selected||parked||moved)){
      try{handStatus=!unknown&&matches()?'changed':'unknown';}catch{handStatus='unknown';}
    }
    return {ok:/** @type {const} */(false),reason:stopped??recovery??eatingStopReason(context)??reason,unknown,
      ...(handStatus?{handStatus}:{})};
  }
  try{
    if(!current())return failed('equipmentChanged');
    if(hand==='main'&&(selection.source==='initial'||selection.selected!==slot-36)){
      const result=await ports.selectHotbar(slot-36,context,current);
      if(result.status!=='selected')return failed(result.status==='notSent'&&!current()?'equipmentChanged':'selectionUnknown',result.status==='unknown');
      active=ports.selection();
      if(active.selected!==slot-36||active.source==='initial'||active.source==='uncertain')return failed('selectionUnknown');
      selected=active.selected!==previous;
    }
    if(spare!==null){
      const other=at(before,spare).stack;
      const reason=other?await exchange('equip',{equipmentSlot:hand,from:spare,item:other.id},spare,slot):
        await exchange('unequip',{equipmentSlot:hand,to:spare,item:stack.id},slot,spare);
      if(reason)return failed('equipmentFailed',reason==='unknown');
      parked=true;
    }
    if(from!==slot){
      const reason=await exchange('equip',{equipmentSlot:hand,from,item:stack.id},from,slot);
      if(reason)return failed(reason==='unknown'?'equipmentFailed':reason,reason==='unknown');
      moved=true;
    }
    if(!current())return failed('equipmentChanged');
    return {ok:true,needsRestore:selected||parked||moved&&(original.count>0||stack.count>1||!!bowl),restore,
      ...([bow,crossbow,trident].includes(stack.id)?{restoreLauncher}:{}),
      ...(stack.id==='minecraft:fishing_rod'?{restoreAfterCast}:{})};
  }catch{return failed('equipmentFailed',true);}
}

export { prepareHand as prepareFood };

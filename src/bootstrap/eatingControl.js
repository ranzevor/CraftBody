import { createActionResult } from '../contracts/action-result.js';
import { isGoldenApple, isSoupFood } from '../contracts/eating.js';
import { eatingMessage } from '../contracts/eating-reasons.js';
import { builtinItemDefaults, readBuiltinItemPrototype } from '../rules/itemRules.js';
import { materializeItemDefaultComponent } from '../adapters/minecraft/itemDefaultComponents.js';
import { createComponentDecodeBudget } from '../adapters/minecraft/componentDecodeBudget.js';
import { servingConfirmed } from '../inventory/eatingSettlement.js';
import { chooseFood, eatingStopReason, prepareFood } from '../inventory/eating.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {Readonly<{stack:Stack,limit:number,initialCount:number}>} Meal */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/eating.js').EatRequest} Request */
/** @typedef {import('../contracts/eating.js').EatData} Data */
/** @typedef {import('./eatingTransport.js').ServingResult} Serving */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../inventory/eating.js').FoodChoice} Choice */
/** @typedef {import('../inventory/eating.js').FoodPorts & {getDomain:()=>Domain|null,
 * consume:(choice:Choice,context:Context,target?:number)=>Promise<Serving>,pendingResult:(context:Context)=>(()=>Serving)|null}} Ports */

/** 按正式物品表物化默认碗，精确条件与网络输入使用同一个完整组件表示。
 * @returns {Choice['stack']} */
export function defaultSoupBowl(){
  const food=readBuiltinItemPrototype('minecraft:mushroom_stew')?.components['minecraft:food'];
  if(food?.using_converts_to?.id!=='minecraft:bowl')throw new TypeError('缺少固定版本的汤碗原型。');
  return materializeItemDefaultComponent('minecraft:food',food,createComponentDecodeBudget(),builtinItemDefaults).using_converts_to;
}

/** @param {Domain} domain */
function hunger(domain){
  const health=domain.playerPort.snapshot().vitals.lastHealthInput;
  return health&&health.sequence>0&&Number.isInteger(health.food)&&health.food>=0&&health.food<=20?health.food:null;
}

/** @param {Ports} ports */
export function createEatingControl(ports){
  /** @type {WeakMap<Context,Domain>} */const owners=new WeakMap();
  /** 选装和恢复都要在实际提交前复核，不能让换槽打断后续使用。 @param {Context} context */
  function canEquip(context){
    const owner=owners.get(context);
    if(!owner)return true;
    if(ports.getDomain()!==owner)return false;
    const player=owner.playerPort.snapshot();
    return !player.deathObserved&&player.abilities.gamemode===0&&!player.metadataFlags.living.usingItemRequested;
  }
  /** 受理时只保留实体、窗口及指定来源的有效物品。数量由执行时的服务端同步决定。
   * @param {Request} input @returns {{scope:Choice['before']['scope'],generation:number,stack?:Choice['stack'],reason?:string}} */
  function capture(input){
    const {scope,generation,windowId,slots,lastFullSequence,stateId}=ports.snapshot();
    if(windowId!==0)return {scope,generation,reason:'externalWindowActive'};
    if(input.from===undefined)return {scope,generation};
    if(lastFullSequence===null||stateId===null)return {scope,generation,reason:'inventoryUnavailable'};
    try{
      const {stack}=inventoryStackState(slots[input.from]);
      return stack?{scope,generation,stack}:{scope,generation,reason:'foodNotFound'};
    }catch{return {scope,generation,reason:'itemStackUnavailable'};}
  }
  /** @param {Request} input */
  function prepareEat(input){
    /** @type {ReturnType<typeof capture>|null} */let source=null;
    try{source=capture(input);}catch{}
    /** @param {Context} context */
    return context=>execute(input,context,source);
  }
  /** @param {Request} input @param {Context} context @param {ReturnType<typeof capture>|null} source @param {Meal} [meal] */
  async function execute(input,context,source,meal){
    const domain=ports.getDomain(),window=domain?.inventoryPort.window();
    let confirmed=0,sent=false,needsRestore=false;
    /** @type {Map<string,Choice['stack']>} */const used=new Map();
    if(meal)used.set(meal.stack.id,meal.stack);
    /** @type {number|null} */let before=null;
    /** @type {number|null} */let after=null;
    /** @type {Choice|null} */let last=null;
    /** @type {Serving|null} */let prior=null;
    /** @type {Serving|null} */let serving=null;
    function refreshFood(){
      try{
        if(!domain||!window||ports.getDomain()!==domain)return 'stale';
        const latest=domain.inventoryPort.window();
        if(latest?.scope!==window.scope||latest.generation!==window.generation)return 'stale';
        const observed=hunger(domain);
        if(observed===null)return 'foodUnavailable';
        after=observed;
        return null;
      }catch{return 'stale';}
    }
    /** @param {string|null} reason @param {boolean} [uncertain] */
    function finish(reason,uncertain=false){
      const pending=ports.pendingResult(context);
      /** @param {Serving|null} part */
      function project(part){
        const facts=part?.facts??prior?.facts;
        const complete=confirmed+(servingConfirmed(part?.facts)?1:0);
        const inventoryConfirmed=facts?.inventoryConfirmed??false;
        const unknown=!!part?.attempted&&!part.confirmed;
        const consumedCount=unknown&&!inventoryConfirmed?null:confirmed+(part?.facts?.inventoryConfirmed?1:0);
        const bowlCount=isSoupFood(input.item)?consumedCount??confirmed:0;
        let finalReason=reason;
        let foodAfter=part?.facts&&(!part.confirmed||input.targetFood===undefined)?part.facts.foodAfter:after;
        // 清理只能释放原手，不能补做选装。迟到双确认仍须用当前饥饿值复核目标。
        if(pending&&part?.confirmed){
          const issue=refreshFood();
          foodAfter=issue||input.targetFood===undefined?facts?.foodAfter??null:after;
          const met=input.targetFood!==undefined?(foodAfter??-1)>=input.targetFood:complete>=(input.count??1);
          if(!issue&&!needsRestore&&met&&reason===serving?.reason)finalReason=null;
        }
        /** @type {Data} */const data={item:last?.stack.id??input.item??null,hand:last?.hand??input.hand??null,
          foodBefore:confirmed?before:facts?.foodBefore??before,
          foodAfter,consumedCount,...(bowlCount?{bowlCount}:{}),
          confirmedCount:complete,inventoryConfirmed,foodConfirmed:facts?.foodConfirmed??false,
          ...(facts?.effectsConfirmed===undefined?{}:{effectsConfirmed:facts.effectsConfirmed&&facts.useCompleted===true}),
          sentToServer:sent||!!part?.sent,reason:finalReason,message:eatingMessage(finalReason)};
        return createActionResult(unknown||uncertain?'unknown':!finalReason?'achieved':complete?'partial':'unmet',data);
      }
      const action=project(serving);
      return pending?createActionResult(action.outcome,action.data,()=>project(pending())):action;
    }
    try{
      if(!domain||!window||!source)return finish('inventoryUnavailable');
      if(domain.inventoryPort.snapshot().scope!==source.scope||source.scope.sessionRef!==context.sessionRef||
        source.scope.epoch!==context.epoch||source.scope.dimensionEpoch!==context.dimensionEpoch)return finish('stale');
      if(window.generation!==source.generation)return finish('windowChanged');
      if(window.window)return finish('externalWindowActive');
      owners.set(context,domain);
      before=hunger(domain);
      if(before===null)return finish('foodUnavailable');
      if(input.targetFood!==undefined&&before>=input.targetFood){after=before;return finish(null);}
      const filter=/** @type {{using_converts_to?:{id:string}}|undefined} */(input.components?.['minecraft:food']);
      const bowl=isSoupFood(input.item)||filter?.using_converts_to?.id==='minecraft:bowl'?defaultSoupBowl():undefined;
      for(;;){
        const stop=eatingStopReason(context);
        if(stop)return finish(stop);
        const current=domain.inventoryPort.window();
        if(ports.getDomain()!==domain||current?.scope!==window.scope||current.generation!==window.generation)return finish('stale');
        const player=domain.playerPort.snapshot();
        if(player.abilities.gamemode!==0)return finish('survivalRequired');
        if(player.metadataFlags.living.usingItemRequested)return finish('handBusy');
        const food=hunger(domain);
        if(food===null)return finish('foodUnavailable');
        if(input.targetFood!==undefined&&food>=input.targetFood){after=food;return finish(null);}
        const state=ports.snapshot();
        if(state.scope!==source.scope)return finish('stale');
        if(source.reason)return finish(source.reason);
        if(meal&&confirmed>=meal.limit)return finish('foodNotFound');
        if(meal&&countMatchingInventory(state,meal.stack)!==meal.initialCount-confirmed)return finish('inventoryChanged');
        if(input.from!==undefined&&source.stack){
          try{
            const {stack}=inventoryStackState(state.slots[input.from]);
            if(confirmed&&isSoupFood(input.item)&&bowl&&stack?.count===1&&sameInventoryItem(stack,bowl))return finish('foodNotFound');
            if(stack&&!sameInventoryItem(source.stack,stack))return finish('inventoryChanged');
          }catch{return finish('itemStackUnavailable');}
        }
        const remaining=input.count===undefined?input:{...input,count:input.count-confirmed};
        const id=input.item&&!input.item.includes(':')?'minecraft:'+input.item:input.item;
        const golden=id&&isGoldenApple(id)?{id,food:readBuiltinItemPrototype(id)?.components['minecraft:food'],effects:player.effects}:undefined;
        const selected=chooseFood(remaining,state,ports.selection(),food,used,bowl,golden);
        if(!selected.ok)return finish(selected.reason);
        const choice=meal?Object.freeze({...selected.choice,expectedCount:meal.initialCount-confirmed}):selected.choice;
        const prepared=await prepareFood(choice,ports,context,()=>canEquip(context));
        if(!prepared.ok)return finish(prepared.reason,prepared.unknown);
        needsRestore=prepared.needsRestore;
        try{
          serving=await ports.consume(choice,context,input.targetFood);
          if(!prior||serving.attempted)last=choice;
        }catch{
          return finish(eatingStopReason(context)??await prepared.restore(0)??'notSent');
        }
        sent||=serving.sent;
        if(!serving.confirmed){
          if(!serving.attempted&&!context.signal.aborted){
            const problem=await prepared.restore(0);
            if(problem)return finish(problem);
          }
          if(serving.reached!==null&&input.targetFood!==undefined){
            after=serving.reached;
            const issue=refreshFood();
            return finish(issue??(after>=input.targetFood?null:'foodChanged'));
          }
          return finish(serving.reason??'unconfirmed');
        }
        if(!confirmed)before=serving.facts?.foodBefore??before;
        after=serving.facts?.foodAfter??null;
        used.set(choice.stack.id,choice.stack);
        const restored=await prepared.restore(1);
        if(restored)return finish(restored);
        if(input.targetFood!==undefined){
          const issue=refreshFood();
          if(issue)return finish(issue);
          if(after!==null&&after>=input.targetFood)return finish(null);
        }else if(confirmed+1>=(input.count??1))return finish(null);
        confirmed++;
        prior=serving;
        serving=null;
      }
    }catch{return finish(eatingStopReason(context)??'stale',!!serving?.attempted);}
    finally{owners.delete(context);}
  }
  /** @param {Request} input @param {Context} context */
  function eat(input,context){return prepareEat(input)(context);}
  /** 补给只能花费已获准的份数。物品身份来自本次取得的实物或接纳时绑定的样本。
   * @param {Request} input @param {Context} context @param {Meal} meal */
  function eatSupply(input,context,meal){return execute(input,context,capture(input),meal);}
  return Object.freeze({eat,prepareEat,eatSupply,canEquip,currentWindowGeneration:()=>ports.getDomain()?.inventoryPort.window()?.generation??null});
}

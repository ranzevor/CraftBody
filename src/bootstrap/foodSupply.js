import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { foodProgress, foodResult } from '../contracts/food-supply.js';
import { pickupExhausted } from '../contracts/pickup.js';
import { ordinaryNutrition } from '../inventory/eating.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';
import { pickupInventoryReady } from '../inventory/pickup.js';
import { defaultPlayerStack } from './defaultItemStack.js';
import { walkingPolicy } from './walkingControl.js';
import { readBook } from './workstationAccess.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/food-supply.js').FoodRequest} Request */
/** @typedef {import('../contracts/food-supply.js').FoodReason} Reason */
/** @typedef {import('../contracts/food-supply.js').FoodProgress} Progress */
/** @typedef {import('../contracts/pickup.js').PickupObservations} Observations */
/** @typedef {import('../contracts/pickup.js').PickupData} Pickup */
/** @typedef {import('../contracts/eating.js').EatData} Meal */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {Readonly<{item:string,craftedCount:number,storedCount:number,completedBatches:number,
 * windowClosed:boolean|null,windowRef:string|null,approach?:{sentToServer:boolean},
 * consumed:readonly {item:string,count:number}[],remainders:readonly unknown[]}>} Craft */
/** @typedef {Pick<Parameters<typeof import('./pickupControl.js').createPickupControl>[0],'getDomain'|'valid'|'snapshot'|'readyForNextLeg'> & {
 * pickup:ReturnType<typeof import('./pickupControl.js').createPickupControl>['prepare'],
 * eat:ReturnType<typeof import('./eatingControl.js').createEatingControl>['eatSupply'],
 * workbench:Pick<ReturnType<typeof import('./craftingControl.js').createCraftingControl>,'craft'|'referenceFor'>,
 * defaultStack?:(id:string)=>Stack|null}} Ports */

/** @param {Domain} domain */
function foodLevel(domain){
  const health=domain.playerPort.snapshot().vitals.lastHealthInput;
  return health&&health.sequence>0&&Number.isInteger(health.food)&&health.food>=0&&health.food<=20?health.food:null;
}

/** 主动指定制作只允许一批三份小麦换一份同组件面包，禁止复用同名改配方。
 * @param {Ports} ports @param {Domain} domain @param {Stack} expected */
function breadRecipe(ports,domain,expected){
  const book=readBook(domain);
  if(!book?.complete||expected.id!=='minecraft:bread')return null;
  const recipe=book.recipes.find(r=>r.id==='minecraft:bread');
  if(!recipe||recipe.kind!=='shaped'&&recipe.kind!=='shapeless'||recipe.result?.count!==1||
     !sameInventoryItem(recipe.result,expected)||recipe.ingredients?.length!==3||
     recipe.ingredients.some(i=>i.itemIds.length!==1||i.itemIds[0]!=='minecraft:wheat'))return null;
  return ports.workbench.referenceFor(book,recipe.id);
}

/** @param {Progress} progress @param {Meal} data */
function mealFacts(progress,data){
  progress.sentToServer||=data.sentToServer;
  progress.consumedCount=data.consumedCount;
  progress.confirmedCount=data.confirmedCount;
  progress.foodAfter=data.foodAfter;
}

/** @param {Progress} progress @param {Craft} data @param {number} picked */
function craftFacts(progress,data,picked){
  progress.sentToServer||=data.approach?.sentToServer===true;
  progress.craftedCount=data.craftedCount;
  progress.storedCount=picked+data.storedCount;
}

/** 三种计量都从本次开始时计算。只有实际缺少的份数才能向下一种来源申请。
 * @param {Request} request @param {Progress} progress @param {number} nutrition */
export function foodNeeded(request,progress,nutrition){
  if(request.unit==='food')return Math.max(0,request.count-(progress.storedCount??0));
  if(request.unit==='reserve')return Math.max(0,request.count-(progress.finalCount??0));
  if(progress.foodAfter===null)return 0;
  const servings=Math.ceil(Math.max(0,request.count-progress.foodAfter)/nutrition);
  return Math.max(0,servings-((request.sources.includes('inventory')?progress.finalCount:progress.storedCount)??0));
}

/** @param {Ports} ports */
export function createFoodControl(ports){
  /** @param {Request} input */
  function prepare(input){
    const owner=ports.getDomain();
    /** @type {Stack|null} */let sample=null;
    if(owner&&input.likeSlot!==undefined){
      try{
        const initial=ports.snapshot();
        if(pickupInventoryReady(initial))sample=inventoryStackState(initial.slots[input.likeSlot]).stack;
      }catch{sample=null;}
    }
    /** @param {Context} context @param {Observations} observations */
    return (context,observations)=>run(input,context,observations,owner,sample);
  }

  /** @param {Request} input @param {Context} context @param {Observations} observations @param {Domain|null} owner @param {Stack|null} sample */
  async function run(input,context,observations,owner,sample){
    if(!owner||owner!==ports.getDomain()||!context.authorizationScope.permissions.includes('observe'))return foodResult(input,'unavailable');
    const domain=owner,progress=foodProgress(),eating=input.unit==='hunger';
    let picked=0,initialCount=0;
    /** @type {Result|null} */let craft=null;
    /** @type {Result|null} */let meal=null;
    /** @type {'pickup'|'craft'|'eat'|null} */let phase=null;
    const timely=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
    /** @type {()=>number|null} */let measure=()=>null;
    /** @param {Reason|null} reason @param {boolean} [unknown] */
    function finish(reason,unknown=false){
      const draft=foodResult(input,reason,progress,unknown);
      return createActionResult(draft.outcome,draft.data,cleanup=>{
        const facts={...progress};
        let issue=reason,lost=unknown;
        if(meal){
          const last=settleActionResult(meal,cleanup);
          if(last!==meal){
            const data=/** @type {Meal} */(last.data);
            mealFacts(facts,data);
            if(data.consumedCount===null||facts.storedCount===null)facts.finalCount=null;
            else{
              const after=measure();
              facts.finalCount=after===initialCount+facts.storedCount-data.consumedCount?after:null;
            }
            if(facts.finalCount!==null&&data.foodAfter!==null&&data.confirmedCount>0&&data.consumedCount===data.confirmedCount){
              if(last.outcome==='achieved'&&data.foodAfter>=input.count){issue=null;lost=false;}
              else if(last.outcome==='partial'&&data.foodAfter<input.count){issue=timely()?'eat':'stopped';lost=false;}
            }
          }
        }else if(craft){
          const last=settleActionResult(craft,cleanup);
          if(last!==craft){
            craftFacts(facts,/** @type {Craft} */(last.data),picked);
            const after=measure();
            facts.finalCount=facts.storedCount!==null&&after===initialCount+facts.storedCount?after:null;
          }
        }
        if(cleanup.status!=='settled'||cleanup.unknownEffects?.length!==0){issue='cleanup';lost=true;}
        return foodResult(input,issue,facts,lost);
      });
    }
    try{
      const first=domain.playerPort.snapshot(),before=ports.snapshot();
      if(!pickupInventoryReady(before)||first.scope.sessionRef!==context.sessionRef||first.scope.epoch!==context.epoch||
        first.scope.dimensionEpoch!==context.dimensionEpoch)return finish('unavailable');
      let generation=before.generation;
      const current=()=>{
        if(!timely()||domain!==ports.getDomain()||!ports.valid(context))return false;
        const player=domain.playerPort.snapshot(),state=ports.snapshot();
        return player.scope===first.scope&&player.coverage.player&&!player.deathObserved&&player.abilities.gamemode===0&&
          player.position.replyCompleted&&player.position.lastCorrection===first.position.lastCorrection&&
          domain.entityPort.passenger()?.ride===null&&state.scope===before.scope&&state.generation===generation&&
          pickupInventoryReady(state);
      };
      if(!current())return finish(timely()?'unavailable':'stopped');
      if(input.likeSlot!==undefined&&(!sample||sample.id!==input.item||
         !sameInventoryItem(sample,inventoryStackState(before.slots[input.likeSlot]).stack)))return finish('components');
      const expected=sample??(ports.defaultStack??defaultPlayerStack)(input.item);
      const nutrition=expected&&ordinaryNutrition(expected);
      if(!expected||!nutrition)return finish('unsupported');
      measure=()=>{
        try{
          if(ports.getDomain()!==domain||domain.playerPort.snapshot().scope!==first.scope)return null;
          const now=ports.snapshot();
          return now.scope===before.scope&&now.generation===generation&&pickupInventoryReady(now)?
            countMatchingInventory(now,expected):null;
        }catch{return null;}
      };
      initialCount=countMatchingInventory(before,expected);
      progress.finalCount=initialCount;
      if(eating){
        progress.foodBefore=progress.foodAfter=foodLevel(domain);
        if(progress.foodBefore===null)return finish('unavailable');
        if(progress.foodBefore>=input.count)return finish(null);
      }
      if(input.unit==='reserve'&&initialCount>=input.count)return finish(null);
      const needed=()=>foodNeeded(input,progress,nutrition);
      const sync=()=>{
        progress.finalCount=measure();
        if(eating)progress.foodAfter=foodLevel(domain);
        if(progress.storedCount===null||progress.consumedCount===null||
           progress.finalCount!==initialCount+progress.storedCount-progress.consumedCount)progress.finalCount=null;
        return progress.finalCount!==null&&(!eating||progress.foodAfter!==null);
      };
      if(needed()>0&&input.sources.includes('drops')){
        if(input.strictQuantity)return finish('strict');
        const collect=ports.pickup({unit:'items',count:needed(),radius:input.radius,item:input.item,
          entityRef:input.entityRef,fixedPosition:input.fixedPosition},expected);
        phase='pickup';
        const action=await collect(context,observations);
        phase=null;
        const data=/** @type {Pickup} */(action.data);
        progress.sentToServer||=data.sentToServer;
        progress.storedCount=data.storedCount;
        if(!sync()||data.storedCount===null||action.outcome==='unknown')return finish('unknown',true);
        picked=data.storedCount;
        // 途中拾取会撤销前进输入。等余速归零再换手、开台，或交给下一次操作。
        if(data.sentToServer){
          while(current()&&!ports.readyForNextLeg())await context.clock.waitUntil(
            Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+walkingPolicy.frameMs),context.signal);
          if(!sync())return finish('unknown',true);
        }
        if(!current())return finish(timely()?'changed':'stopped');
        if(action.outcome!=='achieved'&&!pickupExhausted(data))return finish('pickup');
        if(input.entityRef&&needed())return finish('noFood');
      }
      let limited=false;
      if(needed()>0&&input.sources.includes('craft')){
        if(!current())return finish(timely()?'changed':'stopped');
        const recipeRef=breadRecipe(ports,domain,expected);
        if(!recipeRef)return finish('recipe');
        const batches=Math.min(input.maxBatches,needed());
        limited=batches<needed();
        const wheat=Object.freeze({item:'minecraft:wheat'});
        // 途中取得同名食物不能继续按旧缺口投料。开台后仅统计背包、快捷栏和副手，排除结果格和原料格。
        /** @param {number|null} stock @param {number} stored */
        const wanted=(stock,stored)=>{
          if(!timely()||domain!==ports.getDomain()||domain.playerPort.snapshot().scope!==first.scope||
            stock===null||stock!==initialCount+picked+stored||stored>=batches)return false;
          return foodNeeded(input,{...progress,storedCount:picked+stored,finalCount:stock,
            foodAfter:eating?foodLevel(domain):null},nutrition)>0;
        };
        phase='craft';
        craft=await ports.workbench.craft({item:input.item,recipeId:'minecraft:bread',recipeRef,craftBatches:batches,
          materials:{0:wheat,1:wheat,2:wheat},fixedPosition:input.fixedPosition,...input.station},context,undefined,undefined,{
          beforeOpen:()=>wanted(measure(),0),sent:()=>{progress.sentToServer=true;},
          canProduce(state,stored){
            if(state.scope!==before.scope||state.layout.type!=='minecraft:crafting'||state.layout.playerSlotOffset!==10)return false;
            const bag=domain.inventoryPort.snapshot();
            if(bag.scope!==before.scope)return false;
            const slots=[...bag.slots.slice(0,9),...state.slots.slice(10,46),bag.slots[45]];
            return slots.length===46&&wanted(countMatchingInventory({slots},expected),stored);
          }
        });
        phase=null;
        const data=/** @type {Craft} */(craft.data);
        craftFacts(progress,data,picked);
        const after=ports.snapshot();
        // 只接纳制作服务自开并确认已关闭的窗口换代。失败时绝不接着执行进食。
        if(data.windowClosed===true&&!data.windowRef&&after.scope===before.scope)generation=after.generation;
        if(!sync()||craft.outcome==='unknown')return finish('unknown',true);
        if(craft.outcome!=='achieved')return finish('craft');
        if(data.item!==input.item||data.windowClosed!==true||data.windowRef||data.completedBatches!==batches||
          data.craftedCount!==batches||data.storedCount!==batches||data.consumed.length!==1||
          data.consumed[0].item!=='minecraft:wheat'||data.consumed[0].count!==3*batches||data.remainders.length)
          return finish('unknown',true);
      }
      if(!current())return finish(timely()?'changed':'stopped');
      if(!sync())return finish('unknown',true);
      const shortage=limited?'limit':'noFood';
      if(!eating)return finish(needed()?shortage:null);
      const level=progress.foodAfter;
      if(level===null||level>=input.count)return finish('changed');
      const usable=input.sources.includes('inventory')?progress.finalCount:progress.storedCount;
      if(!usable||progress.finalCount===null)return finish(shortage);
      const limit=Math.min(usable,Math.ceil((input.count-level)/nutrition));
      phase='eat';
      meal=await ports.eat({item:input.item,hand:input.hand,targetFood:input.count},context,
        {stack:expected,limit,initialCount:progress.finalCount});
      phase=null;
      const data=/** @type {Meal} */(meal.data);
      mealFacts(progress,data);
      // 食用包已经尝试写出时，未收到该份库存确认的旧快照不能充当最终余量。
      progress.finalCount=data.consumedCount===null?null:measure();
      if(data.consumedCount===null||progress.storedCount===null||
         progress.finalCount!==initialCount+progress.storedCount-data.consumedCount)progress.finalCount=null;
      if(meal.outcome==='unknown'||data.consumedCount===null||data.consumedCount>limit||data.confirmedCount>limit||
         progress.finalCount===null)return finish('unknown',true);
      if(meal.outcome==='achieved'&&data.foodAfter!==null&&data.foodAfter>=input.count&&data.confirmedCount)
        return finish(null);
      return finish(!timely()?'stopped':data.confirmedCount===limit?shortage:'eat');
    }catch{
      if(phase==='pickup'||phase==='craft')progress.storedCount=null;
      if(phase==='craft')progress.craftedCount=null;
      if(phase==='eat'){progress.foodAfter=null;progress.consumedCount=null;}
      progress.finalCount=null;
      const unknown=phase!==null||!!meal||!!craft||!!picked;
      return finish(unknown?'unknown':timely()?'unavailable':'stopped',unknown);
    }
  }
  return Object.freeze({prepare});
}

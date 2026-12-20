import { validCraftMaterials } from '../contracts/craft-materials.js';
import { craftBatchCount, unavailableCraft } from './crafting.js';
import { craftSamplesCurrent, filterCraftRecipe } from './craftMaterials.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { currentCutInput, stonecutterWindow } from './stonecutterMenu.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickSubmission} Submission */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').CraftClickAccess} Access */
/** @typedef {import('../contracts/inventory-transaction.js').CuttingPorts} Ports */
/** @typedef {import('../contracts/inventory-transaction.js').CraftRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').CraftResult} Result */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('./craftMaterials.js').BoundIngredient} Ingredient */
/** @typedef {import('./crafting.js').Steps & {choose:(before:Snapshot,index:number,valid:(current:Snapshot)=>boolean)=>Promise<Submission>}} Steps */
/** @typedef {{slot:number,stack:Stack,uses:number,index:number}} Supply */
class CutStop extends Error {}
/** @param {string} reason @returns {never} */
function stop(reason){throw new CutStop(reason);}
/** @param {Snapshot} view */
function selection(view){return view.properties?.find(row=>row.property===0)?.value;}
/** @param {Snapshot} a @param {Snapshot} b */
function sameMenu(a,b){
  return stonecutterWindow(b)&&a.windowRef===b.windowRef&&a.windowId===b.windowId&&a.generation===b.generation&&
    a.scope.sessionRef===b.scope.sessionRef&&a.scope.epoch===b.scope.epoch&&a.scope.configurationEpoch===b.scope.configurationEpoch&&
    a.scope.dimensionEpoch===b.scope.dimensionEpoch&&a.scope.entityRevision===b.scope.entityRevision;
}
/** @param {Snapshot} view @param {number} slot */
function cell(view,slot){
  const entry=slot===0?currentCutInput(view):view.slots[slot],src=entry?.source;
  if(!entry||!src||entry.kind==='unresolved'||view.lastFullSequence===null||src.sequence>view.lastSequence)return null;
  const menu=src.windowId===view.windowId&&src.slot===slot;
  const player=slot>=2&&(src.windowId===0||src.windowId===-2)&&src.slot===slot+7;
  if(src.kind==='windowItems'?!(menu&&src.sequence===view.lastFullSequence||player&&src.windowId===0&&src.sequence>view.lastFullSequence):
    !(src.kind==='setSlot'&&(menu||player)&&src.sequence>view.lastFullSequence))return null;
  return inventoryStackState(entry);
}
/** @param {Stack} stack */
function limit(stack){return Math.min(99,inventoryMaxStackSize(stack));}

/** 选项取决于本次投入的物品。相同描述号保持服务端声明顺序，不能先按目标过滤。
 * @param {readonly Recipe[]} recipes @param {Recipe} target @param {string} input @param {Ports} ports */
function optionIndex(recipes,target,input,ports){
  const key=target.result&&ports.descriptionId(target.result.id);
  if(!key)return -1;
  let index=0,seen=false;
  for(const recipe of recipes){
    if(recipe.kind!=='stonecutting'||!recipe.ingredients?.[0]?.itemIds.includes(input))continue;
    if(recipe===target){seen=true;continue;}
    const other=recipe.result&&ports.descriptionId(recipe.result.id);
    if(!other)return -1;
    if(other<key||other===key&&!seen)index++;
  }
  return seen&&index<=32767?index:-1;
}

/** 小堆先用完。原料格只在最后一件取出后才有空位，检查每一批入包时可用的容量。
 * @param {Snapshot} view @param {Ingredient} ingredient @param {Stack} output @param {number} batches */
function supplies(view,ingredient,output,batches){
  const max=limit(output);
  /** @type {Supply[]} */const sources=[];
  let room=0,total=0;
  for(let slot=2;slot<38;slot++){
    const state=cell(view,slot);if(!state)continue;
    const {stack,count}=state;
    if(!stack){room+=max;continue;}
    if(output.id!=='minecraft:bundle'&&sameInventoryItem(stack,output))room+=Math.max(0,max-count);
    if(stack.id==='minecraft:bundle'||!ingredient.itemIds.includes(stack.id)||count>limit(stack)||
       ingredient.sample&&!sameInventoryItem(stack,ingredient.sample))continue;
    sources.push({slot,stack,uses:0,index:-1});total+=count;
  }
  if(total<batches)return 'materialsUnavailable';
  sources.sort((a,b)=>a.stack.count-b.stack.count);
  let left=batches;
  for(const source of sources){
    const used=source.uses=Math.min(source.stack.count,left);left-=used;
    if(sameInventoryItem(source.stack,output))room+=used;
    else if(used===source.stack.count){
      if(room<(used-1)*output.count)return 'noOutputSpace';
      room+=max;
    }
    room-=used*output.count;
    if(room<0)return 'noOutputSpace';
    if(!left)break;
  }
  return sources.filter(source=>source.uses>0);
}

/** @param {Snapshot} view @param {Stack} output */
function destination(view,output){
  let empty=-1;
  for(let i=2;i<38;i++){
    const value=cell(view,i);if(!value)continue;
    if(!value.stack){if(empty<0)empty=i;}
    else if(output.id!=='minecraft:bundle'&&value.count<limit(output)&&sameInventoryItem(value.stack,output))return i;
  }
  return empty;
}

/** @param {Snapshot} before @param {Snapshot} now @param {number} [except] */
function sameSlots(before,now,except=-1){
  return before.cursor===now.cursor&&now.slots.every((entry,i)=>i===except||entry===before.slots[i]);
}

/** @param {Request} request @param {Context} context @param {Ports} ports @param {Steps} steps @returns {Promise<Result>} */
export async function runStonecutting(request,context,ports,steps){
  const initial=steps.snapshot();
  if(!stonecutterWindow(initial)||!ports.current()||initial.scope.sessionRef!==context.sessionRef||
    initial.scope.epoch!==context.epoch||initial.scope.dimensionEpoch!==context.dimensionEpoch)return unavailableCraft(request,'craftingWindowUnavailable');
  if(!request.item||request.craftBatches!==undefined&&(!Number.isSafeInteger(request.craftBatches)||request.craftBatches<1)||
    request.minOutputCount!==undefined&&(!Number.isSafeInteger(request.minOutputCount)||request.minOutputCount<1)||
    request.maxExtraOutput!==undefined&&(!Number.isSafeInteger(request.maxExtraOutput)||request.maxExtraOutput<0))return unavailableCraft(request,'invalidQuantity');
  if(initial.cursor?.kind!=='empty')return unavailableCraft(request,'cursorOccupied');
  if(cell(initial,0)?.count!==0||cell(initial,1)?.count!==0)return unavailableCraft(request,'cutInputOccupied');
  if(selection(initial)!==0&&selection(initial)!==-1)return unavailableCraft(request,'cutChoiceMismatch');
  const {materials}=request,samples=ports.materialSamples;
  if(materials&&(!validCraftMaterials(materials)||Object.values(materials).some(rule=>
    rule.likeSlot!==undefined&&!samples?.has(rule.likeSlot))))return unavailableCraft(request,'materialSampleUnavailable');
  if(samples&&!craftSamplesCurrent(initial,samples))return unavailableCraft(request,'materialsChanged');
  const book=ports.recipes();
  if(!book?.received||!book.complete||book.sessionEpoch!==initial.scope.epoch||
    book.configurationEpoch!==initial.scope.configurationEpoch)return unavailableCraft(request,'recipesUnavailable');
  /** @type {{recipe:Recipe,output:Stack,sources:Supply[],requestedBatches:number}|null} */let plan=null;
  let reason='recipeUnavailable';
  for(const recipe of book.recipes){
    const output=recipe.result;
    if(recipe.kind!=='stonecutting'||!output||output.id!==request.item||request.recipeId&&request.recipeId!==recipe.id||
      !Number.isInteger(output.count)||output.count<1||output.count>limit(output)||recipe.ingredients?.length!==1)continue;
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return unavailableCraft(request,'expired');
    const filtered=filterCraftRecipe(recipe,materials,samples),ingredient=filtered?.ingredients?.[0];
    if(!ingredient){if(reason==='recipeUnavailable')reason='materialMismatch';continue;}
    const requestedBatches=craftBatchCount(request,output.count);
    if(!requestedBatches||requestedBatches*output.count>2147483647){reason='overproduction';continue;}
    const sources=supplies(initial,ingredient,output,requestedBatches);
    if(typeof sources==='string'){reason=sources;continue;}
    const indices=new Map();
    for(const source of sources){
      let index=indices.get(source.stack.id);
      if(index===undefined){index=optionIndex(book.recipes,recipe,source.stack.id,ports);indices.set(source.stack.id,index);}
      source.index=index;
    }
    if(sources.some(source=>source.index<0)){reason='recipeUnavailable';continue;}
    plan={recipe,output,sources,requestedBatches};break;
  }
  if(!plan)return unavailableCraft(request,reason);
  const {recipe,output,sources,requestedBatches}=plan;
  /** @type {Click[]} */const clicks=[];
  /** @type {Map<string,number>} */const consumed=new Map();
  let completedBatches=0,craftedCount=0,storedCount=0,unknown=false;
  const facts=()=>({completedBatches,craftedCount,consumed:Object.freeze([...consumed].map(([item,count])=>Object.freeze({item,count}))),
    remainders:Object.freeze([])});
  /** @param {Result['status']} status @param {string|null} why */
  const result=(status,why)=>Object.freeze({status,reason:why,recipeId:recipe.id,item:request.item,requestedBatches,...facts(),
    storedCount,clicks:Object.freeze(clicks)});
  /** @param {Snapshot} now @param {boolean} [produce] */
  function current(now,produce=false){
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||!ports.current()||!sameMenu(initial,now))return false;
    const live=ports.recipes();
    return live.complete&&live.received&&live.revision===book.revision&&live.recipes===book.recipes&&
      live.sessionEpoch===book.sessionEpoch&&live.configurationEpoch===book.configurationEpoch&&
      (!produce||!ports.canProduce||ports.canProduce(now,storedCount));
  }
  /** @type {((slot:number|null)=>void)|null} */let observe=null;
  /** @type {string|null} */let conflict=null;
  steps.watchGrid(slot=>{
    if(!observe||conflict)return;
    try{observe(slot);}catch(error){conflict=error instanceof CutStop?error.message:'workstationChanged';}
  });
  /** @param {Snapshot} before @param {number} slot @param {0|1} button @param {boolean} produce
   * @param {Access['take']} [take] @param {Access['batch']} [batch] @param {(after:Snapshot)=>void} [stored] */
  async function click(before,slot,button,produce,take,batch,stored){
    const allowed=(/** @type {Snapshot} */ now)=>!conflict&&current(now,produce)&&before.stateId===now.stateId&&
      sameSlots(before,now)&&(!produce||selection(before)===selection(now));
    if(!allowed(steps.snapshot()))stop(conflict??'workstationChanged');
    const next=await steps.click(slot,button,before,{current:allowed,take,batch});
    clicks.push(next);
    if(next.status==='unknown'){unknown=true;stop(next.reason??'unconfirmedClick');}
    if(next.status==='notSent')stop(conflict??(sameSlots(before,steps.snapshot())?next.reason:'workstationChanged')??'notSent');
    ports.confirm?.(next);
    const after=next.after;
    if(!after||!next.matchesPrediction||!sameMenu(initial,after))stop('workstationChanged');
    // 旁格冲突会阻止下一步，但不能抹去本击已经核对的产量或入包增量。
    if(take)batch?.(after);
    stored?.(after);
    // 全量回包可以替换同值槽位。其他来源不得借本次点击改动原料或背包。
    for(let i=0;i<38;i++){
      if(i===slot||take&&i===0||before.slots[i]===after.slots[i])continue;
      const previous=cell(before,i),received=cell(after,i);
      if(!previous||!received||!sameInventoryStackState(previous,received)||
        i===0&&before.lastFullSequence===after.lastFullSequence)stop('workstationChanged');
    }
    return after;
  }

  /** 原版新开空窗的属性 0 初值为 0。投料使其复位为 -1，复位可以晚于光标余量归还。
   * @param {Snapshot} before @param {number|undefined} previous */
  async function reset(before,previous){
    const ready=()=>{
      const now=steps.snapshot();
      if(!current(now,true)||!sameSlots(before,now))stop('workstationChanged');
      if(selection(now)===-1)return true;
      if(selection(now)!==previous)stop('cutChoiceMismatch');
      return false;
    };
    if(!ready()&&(!await steps.wait(ready)||!ready()))stop('cutChoiceUnconfirmed');
    return steps.snapshot();
  }

  /** @param {Snapshot} before @param {number} index */
  async function choose(before,index){
    if(!current(before,true)||before.cursor?.kind!=='empty'||cell(before,0)?.count!==1||
       cell(before,1)?.count!==0||selection(before)!==-1)stop('workstationChanged');
    let selected=false,previewed=false;
    function receipt(){
      if(conflict)stop(conflict);
      const now=steps.snapshot();
      if(!sameMenu(initial,now)||!sameSlots(before,now,1))stop('workstationChanged');
      const value=selection(now);
      if(value===index)selected=true;
      else if(selected||value!==-1)stop('cutChoiceMismatch');
      const preview=cell(now,1);
      if(!preview||previewed&&!preview.count)stop('recipeOutputMismatch');
      if(preview.count){
        if((now.slots[1]?.source.sequence??0)<=before.lastSequence||
           !sameInventoryStackState(preview,{stack:output,count:output.count}))stop('recipeOutputMismatch');
        previewed=true;
      }
      return selected&&previewed?now.lastSequence:null;
    }
    const ready=()=>{
      if(!current(steps.snapshot(),true))stop('workstationChanged');
      return receipt()!==null;
    };
    observe=slot=>{if(slot===1)observe=null;else receipt();};
    unknown=true;
    const sent=await steps.choose(before,index,now=>!conflict&&current(now,true)&&sameSlots(before,now)&&selection(now)===-1);
    if(sent.status==='notSent'){unknown=false;stop(conflict??sent.reason??'cutChoiceUnconfirmed');}
    if(!sent.effectRef)stop('cutChoiceUnconfirmed');
    if(!await steps.wait(ready)||!ready()){
      if(!conflict&&(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs))
        ports.deferChoice?.(sent.effectRef,receipt);
      stop(conflict??'cutChoiceUnconfirmed');
    }
    const confirmed=steps.snapshot();
    if(!ports.confirmChoice(sent.effectRef,confirmed.lastSequence))stop('cutChoiceUnconfirmed');
    unknown=false;
    return confirmed;
  }

  // 只有服务器清空原料和成品格，且光标收到指定组件与数量，才可结算一批。
  /** @param {Snapshot} now @param {number} sequence */
  function take(now,sequence){
    if(!sameMenu(initial,now))return false;
    if((now.slots[0]?.source.sequence??0)<=sequence||(now.slots[1]?.source.sequence??0)<=sequence||
       (now.cursor?.source.sequence??0)<=sequence)return null;
    return cell(now,0)?.count===0&&cell(now,1)?.count===0&&
      sameInventoryStackState(inventoryStackState(now.cursor),{stack:output,count:output.count});
  }
  try{
    let view=initial;
    for(const {slot,stack,uses,index} of sources)for(let n=0;n<uses;n++){
      if(completedBatches)view=await reset(view,selection(view));
      if(view.cursor?.kind!=='empty'||cell(view,0)?.count!==0||cell(view,1)?.count!==0)stop('workstationChanged');
      const material=cell(view,slot);
      if(!material?.stack||!sameInventoryItem(stack,material.stack))stop('sourceChanged');
      // 两件一堆时右键直接拿一件。更大堆先单放一件，再把余量送回原格。
      const held=material.count===2?1:material.count;
      view=await click(view,slot,material.count===2?1:0,true);
      if(!sameInventoryStackState(inventoryStackState(view.cursor),{stack,count:held}))stop('sourceChanged');
      const previous=selection(view);
      view=await click(view,0,held===1?0:1,true);
      if(held>1){
        if(cell(view,slot)?.count!==0||!sameInventoryStackState(inventoryStackState(view.cursor),{stack,count:held-1}))stop('sourceChanged');
        view=await click(view,slot,0,false);
      }
      view=await reset(view,previous);
      const input=cell(view,0);
      if(!input||!sameInventoryStackState(input,{stack,count:1})||destination(view,output)<0)stop('workstationChanged');
      view=await choose(view,index);
      let counted=false;
      const batch=()=>{
        if(!counted){
          counted=true;completedBatches++;craftedCount+=output.count;
          consumed.set(stack.id,(consumed.get(stack.id)??0)+1);
        }
        return facts();
      };
      view=await click(view,1,0,true,take,batch);
      observe=null;
      let remaining=output.count;
      while(remaining){
        if(!sameInventoryStackState(inventoryStackState(view.cursor),{stack:output,count:remaining}))stop('outputCursorChanged');
        const dest=destination(view,output);
        if(dest<0)stop('noOutputSpace');
        const from=cell(view,dest);
        view=await click(view,dest,0,false,undefined,undefined,after=>{
          const stored=cell(after,dest),left=inventoryStackState(after.cursor).count;
          if(!from||!stored||!sameInventoryItem(output,stored.stack)||left>=remaining||
             stored.count-from.count!==remaining-left)stop('outputNotStored');
          storedCount+=remaining-left;remaining=left;
        });
      }
    }
    return result('completed',null);
  }catch(error){
    return result(unknown?'unknown':clicks.some(row=>row.status==='confirmed')?'partial':'notSent',
      error instanceof CutStop?error.message:'craftingUnavailable');
  }
}

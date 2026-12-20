import { validCraftMaterials } from '../contracts/craft-materials.js';
import { craftSamplesCurrent, filterCraftRecipe } from './craftMaterials.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState, inventoryMaxStackSize } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').CraftClickAccess} Access */
/** @typedef {import('../contracts/inventory-transaction.js').CraftResult} Result */
/** @typedef {import('../contracts/inventory-transaction.js').CraftPorts} Ports */
/** @typedef {import('../contracts/inventory-transaction.js').CraftRequest} Request */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('./craftMaterials.js').BoundIngredient} Ingredient */
/** @typedef {{slot:number,stack:Stack,capacity:number,anchored:boolean,redistribute?:boolean}} Supply */
/** @typedef {{slot:number,source:number|null,ingredient:Ingredient,redistribute?:boolean}} Cell */
class CraftStop extends Error {}
const gridSlots=Object.freeze([1,2,3,4,5,6,7,8,9]);
const storageSlots=Object.freeze(Array.from({length:36},(_,i)=>i+10));

/** @param {Snapshot} state */
export function craftingWindow(state){
  return state.windowId>0&&state.layout.kind==='menu'&&state.layout.type==='minecraft:crafting'&&state.layout.playerSlotOffset===10&&
    state.layout.containerSlots===10&&state.slots.length===46&&state.stateId!==null&&state.lastFullSequence!==null;
}
/** @param {Snapshot} a @param {Snapshot} b */
function sameWindow(a,b){return craftingWindow(b)&&b.scope.sessionRef===a.scope.sessionRef&&b.scope.epoch===a.scope.epoch&&
  b.scope.configurationEpoch===a.scope.configurationEpoch&&b.scope.dimensionEpoch===a.scope.dimensionEpoch&&
  b.scope.entityRevision===a.scope.entityRevision&&b.windowId===a.windowId&&b.generation===a.generation;}
/** 只有同一窗口自己的单槽预览回包可以重新签发准备点击。其余45格和光标必须仍是同一份来源。
 * @param {Snapshot} before @param {Snapshot} now */
export function onlyCraftingPreviewChanged(before,now){
  const preview=now.slots[0],source=preview?.source;
  return sameWindow(before,now)&&before.stateId!==now.stateId&&before.lastFullSequence===now.lastFullSequence&&
    now.cursor===before.cursor&&preview!==before.slots[0]&&source?.kind==='setSlot'&&source.slot===0&&
    source.windowId===now.windowId&&source.stateId===now.stateId&&source.sequence>before.lastSequence&&
    source.sequence===now.lastSequence&&now.slots.every((entry,i)=>i===0||entry===before.slots[i]);
}
/** @param {Snapshot} state @param {number} slot */
function at(state,slot){return inventoryStackState(state.slots[slot]);}
/** 未同步的背包格不作为原料、空位或可合并容量。
 * @param {Snapshot} state @param {number} slot */
function storage(state,slot){const cell=state.slots[slot];return cell?.kind==='resolved'||cell?.kind==='empty'?inventoryStackState(cell):null;}
/** @param {Ingredient} ingredient @param {Stack|null} stack */
function accepts(ingredient,stack){return stack!==null&&ingredient.itemIds.includes(stack.id)&&
  (!ingredient.sample||sameInventoryItem(ingredient.sample,stack));}
/** @param {Snapshot} state @param {Stack} stack @param {Map<number,number>} [removed] */
function availableSpace(state,stack,removed=new Map()){
  const max=Math.min(99,inventoryMaxStackSize(stack));let total=0;
  for(const slot of storageSlots){
    const stored=storage(state,slot);if(!stored)continue;const count=stored.count-(removed.get(slot)??0);
    if(count===0)total+=max;else if(sameInventoryItem(stored.stack,stack))total+=Math.max(0,max-count);
  }
  return total;
}
const emptyState=Object.freeze({stack:null,count:0});
/** @param {Snapshot} state @param {number} slot @param {ReadonlyMap<number,State>} [planned] */
function gridState(state,slot,planned){return planned?planned.get(slot)??emptyState:at(state,slot);}
/** 每个需求只占一份；现有输入先留一份在原格，多余部分可拆到另一原料格。
 * @param {Ingredient[]} ingredients @param {Snapshot} state @param {number[]} grid @param {boolean} fixed
 * @param {ReadonlyMap<number,State>} [planned] @param {number} [batches] @param {boolean} [smallFirst] */
function assign(ingredients,state,grid,fixed,planned,batches=1,smallFirst=false){
  /** @type {Supply[]} */const sources=[];
  for(const slot of grid){
    const item=gridState(state,slot,planned);if(!item.stack)continue;
    sources.push({slot,stack:item.stack,capacity:1,anchored:true});
  }
  if(!planned){
    const start=sources.length;
    for(const slot of storageSlots){const item=storage(state,slot);if(item?.stack)sources.push({slot,stack:item.stack,capacity:item.count,anchored:false});}
    if(smallFirst)sources.push(...sources.splice(start).sort((a,b)=>a.capacity-b.capacity));
    for(const slot of grid){const item=at(state,slot);if(item.stack&&item.count>1)sources.push({slot,stack:item.stack,capacity:item.count-1,anchored:false});}
  }
  /** @type {number[][]} */const holders=sources.map(()=>[]);
  const sourceFor=ingredients.map(()=>-1);
  /** @param {number} requirement @param {number} index */
  function matches(requirement,index){const source=sources[index];return (!fixed||!source.anchored||grid[requirement]===source.slot)&&accepts(ingredients[requirement],source.stack);}
  /** @param {number} requirement @param {Set<number>} seen */
  function fill(requirement,seen){
    for(let i=0;i<sources.length;i++){
      if(seen.has(i)||!matches(requirement,i))continue;seen.add(i);
      const owners=holders[i];
      if(owners.length<sources[i].capacity){owners.push(requirement);sourceFor[requirement]=i;return true;}
      for(let j=0;j<owners.length;j++)if(fill(owners[j],seen)){owners[j]=requirement;sourceFor[requirement]=i;return true;}
    }
    return false;
  }
  /** @param {number} index @param {Set<number>} seen */
  function bindGrid(index,seen){
    for(let i=0;i<ingredients.length;i++){
      if(seen.has(i)||!matches(i,index))continue;seen.add(i);
      const previous=sourceFor[i];
      if(previous!==-1&&!bindGrid(previous,seen))continue;
      holders[index]=[i];sourceFor[i]=index;return true;
    }
    return false;
  }
  for(let i=0;i<sources.length;i++)if(sources[i].anchored&&!bindGrid(i,new Set()))return null;
  for(let i=0;i<ingredients.length;i++)if(sourceFor[i]===-1&&!fill(i,new Set()))return null;
  return batches===1?sourceFor.map(index=>sources[index]):reserveBatches(sources,sourceFor,batches,matches,fixed);
}
/** @param {Recipe} recipe @param {Snapshot} state @param {ReadonlyMap<number,State>} [planned] @param {number} [batches] @param {boolean} [smallFirst] @returns {Cell[]|null} */
function placement(recipe,state,planned,batches=1,smallFirst=false){
  const ingredients=recipe.ingredients;
  if(!ingredients||ingredients.length===0||ingredients.length>9)return null;
  if(recipe.kind==='shapeless'){
    if(ingredients.some(i=>!i.itemIds.length))return null;
    const chosen=assign([...ingredients],state,[...gridSlots],false,planned,batches,smallFirst);if(!chosen)return null;
    const free=gridSlots.filter(slot=>!gridState(state,slot,planned).count);
    return ingredients.map((ingredient,i)=>{const s=chosen[i];
      return {slot:s.anchored?s.slot:/** @type {number} */(free.shift()),source:s.anchored?null:s.slot,ingredient};});
  }
  const w=recipe.width??0,h=recipe.height??0;
  if(recipe.kind!=='shaped'||w<1||h<1||w>3||h>3||w*h!==ingredients.length)return null;
  for(let dy=0;dy<=3-h;dy++)for(let dx=0;dx<=3-w;dx++)for(const mirror of [false,true]){
    /** @type {number[]} */const slots=[];
    /** @type {Ingredient[]} */const needs=[];
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const ingredient=ingredients[y*w+(mirror?w-1-x:x)];
      if(ingredient.itemIds.length){needs.push(ingredient);slots.push(1+(dy+y)*3+dx+x);}
    }
    if(!needs.length||gridSlots.some(slot=>gridState(state,slot,planned).count&&!slots.includes(slot)))continue;
    const chosen=assign(needs,state,slots,true,planned,batches,smallFirst);if(!chosen)continue;
    return needs.map((ingredient,i)=>({slot:slots[i],source:chosen[i].anchored?null:chosen[i].slot,ingredient,redistribute:chosen[i].redistribute}));
  }
  return null;
}
/** @param {Request} request @param {number} quantity */
export function craftBatchCount(request,quantity){
  const n=request.craftBatches??(request.minOutputCount===undefined?1:Math.ceil(request.minOutputCount/quantity));
  return Number.isSafeInteger(n)&&n>0&&Number.isSafeInteger(n*quantity)&&
    (request.minOutputCount===undefined||n*quantity>=request.minOutputCount&&n*quantity-request.minOutputCount<=(request.maxExtraOutput??0))?n:0;
}
/** @param {Request} request @param {string} reason @returns {Result} */
export function unavailableCraft(request,reason){return Object.freeze({status:'notSent',recipeId:null,item:request.item,
  requestedBatches:request.craftBatches??0,completedBatches:0,craftedCount:0,storedCount:0,consumed:Object.freeze([]),remainders:Object.freeze([]),
  reason,clicks:Object.freeze([])});}
/** @param {Map<string,number>} counts @param {string} id @param {number} [n] */
function add(counts,id,n=1){counts.set(id,(counts.get(id)??0)+n);}
/** @param {Map<string,number>} counts */
function quantities(counts){return Object.freeze([...counts].map(([item,count])=>Object.freeze({item,count})));}
/** @param {State} value @param {string} id @param {Stack|null} baseline */
function defaultRemainder(value,id,baseline){
  return value.stack?.id===id&&(value.stack.patch?.length===0||baseline!==null&&sameInventoryItem(baseline,value.stack));
}
/** @param {Snapshot} state @param {string} id @param {Stack|null} baseline */
function storedItemCount(state,id,baseline){return storageSlots.reduce((n,slot)=>{
  const value=storage(state,slot);return n+(value&&defaultRemainder(value,id,baseline)?value.count:0);},0);}

/** @param {Snapshot} before @param {Cell[]} cells @param {Map<number,string|null>} returns @param {Stack} output @param {number|null} remainderSlot
 * @param {Map<number,State>} waiting */
function takeReceipt(before,cells,returns,output,remainderSlot,waiting){
  const used=new Set(cells.map(c=>c.slot));
  /** @param {Snapshot} now @param {number} sequence */
  return (now,sequence)=>{
    if(cells.some(c=>(now.slots[c.slot]?.source.sequence??0)<=sequence))return null;
    const cursor=inventoryStackState(now.cursor);
    if(!sameInventoryStackState(cursor,{stack:output,count:output.count}))return false;
    /** @type {Map<string,number>} */const toStorage=new Map();
    /** @type {Map<string,Stack|null>} */const defaults=new Map();
    function baseline(/** @type {string} */ id){
      if(!defaults.has(id)){
        let found=/** @type {Stack|null} */(null);
        for(const s of [before,now])for(const slot of storageSlots){const item=storage(s,slot)?.stack;
          if(item?.id===id&&item.patch?.length===0){found=item;break;}}
        defaults.set(id,found);
      }
      return defaults.get(id)??null;
    }
    for(const slot of gridSlots){
      const prior=at(before,slot),next=at(now,slot);
      if(!used.has(slot)){if(!sameInventoryStackState(prior,next))return false;continue;}
      const remaining=prior.count-1,remainder=returns.get(slot)??null;
      if(!remaining&&remainder){if(next.count!==1||!defaultRemainder(next,remainder,baseline(remainder)))return null;continue;}
      if(remainder&&next.count===remaining+1&&defaultRemainder(next,remainder,baseline(remainder))&&sameInventoryItem(prior.stack,next.stack))continue;
      if(next.count!==remaining||remaining&&!sameInventoryItem(prior.stack,next.stack))return null;
      if(remainder)add(toStorage,remainder);
    }
    for(const [id,n] of toStorage){
      if(remainderSlot===null||(now.slots[remainderSlot]?.source.sequence??0)<=sequence)return null;
      const prior=at(before,remainderSlot),next=at(now,remainderSlot);
      if(!defaultRemainder(next,id,baseline(id))||!sameInventoryItem(prior.stack,next.stack)||next.count!==prior.count+n||
        storedItemCount(now,id,baseline(id))!==storedItemCount(before,id,baseline(id))+n)return null;
    }
    // 在确认回调中绑定原格，不能等到下一轮异步点击时才采样。
    for(const slot of used)if(returns.get(slot)&&at(before,slot).count===1)waiting.set(slot,at(now,slot));
    return true;
  };
}

/** 在首批合法匹配的残量网络中为后续批次留料。原网格每个非空格仍须用于首批，
 * 其余堆可以重分配。例如只有两份指定组件时，不能把第二份先用于首批的自由位置。
 * @param {Supply[]} sources @param {number[]} choice @param {number} batches
 * @param {(requirement:number,index:number)=>boolean} matches @param {boolean} fixed */
function reserveBatches(sources,choice,batches,matches,fixed){
  const size=choice.length;
  if(!size||!Number.isSafeInteger(batches)||batches<1||
     size*batches>sources.reduce((sum,s)=>sum+s.capacity,0))return null;
  const first=1,stock=first+size*2,end=stock+sources.length;
  const cap=Array.from({length:end+1},()=>new Array(end+1).fill(0));
  for(let j=0;j<sources.length;j++)cap[stock+j][end]=sources[j].capacity;
  for(let i=0;i<size;i++){
    const row=first+i,later=row+size;
    cap[0][later]=batches-1;
    for(let j=0;j<sources.length;j++)if(matches(i,j)){
      cap[row][stock+j]=1;
      if(!sources[j].anchored)cap[later][stock+j]=batches-1;
    }
    const from=stock+choice[i];
    cap[row][from]=0;cap[from][row]=1;cap[from][end]--;
  }
  let left=size*(batches-1);
  while(left){
    const parent=new Array(end+1).fill(-1),queue=[0];parent[0]=0;
    for(let i=0;i<queue.length&&parent[end]<0;i++)for(let j=1;j<=end;j++){
      if(parent[j]<0&&cap[queue[i]][j]>0){parent[j]=queue[i];queue.push(j);}
    }
    if(parent[end]<0)return null;
    let step=left;
    for(let j=end;j>0;j=parent[j])step=Math.min(step,cap[parent[j]][j]);
    for(let j=end;j>0;j=parent[j]){cap[parent[j]][j]-=step;cap[j][parent[j]]+=step;}
    left-=step;
  }
  const result=[];
  for(let i=0;i<size;i++){
    const source=sources.find((_,j)=>cap[stock+j][first+i]===1);
    if(!source)return null;
    result.push(source);
  }
  // 有形配方的余量留在原格时，不能自动供给其他原料位置。优先本批拆出，
  // 将等量的背包供应推迟到后批。目标格已有材料时，把需重分配的余量先收回。
  if(fixed)for(let j=0;j<sources.length;j++){
    const surplus=sources[j];
    if(surplus.slot>=10||surplus.anchored)continue;
    const own=result.findIndex(source=>source.anchored&&source.slot===surplus.slot);
    if(own<0)return null;
    for(let i=0;i<size;i++){
      if(i===own)continue;
      let needed=cap[stock+j][first+size+i];
      if(needed>0&&result[i].slot>=10){result[i]=surplus;needed--;}
      if(needed>0)result[own]={...result[own],redistribute:true};
    }
  }
  return result;
}

/** @param {Snapshot} state @param {Ports} ports @param {Map<number,number>} spent */
function storageCapacity(state,ports,spent){
  const image=storageSlots.map(slot=>{const s=storage(state,slot);if(!s)return null;
    const count=s.count-(spent.get(slot)??0),stack=count>0?s.stack:null;
    return {stack,id:stack?.id??null,count,defaults:stack?.patch?.length===0,max:stack?Math.min(99,inventoryMaxStackSize(stack)):0};});
  /** @param {string} id @param {number} count @param {Stack|null} stack */
  return (id,count,stack)=>{
    const defaults=!stack||stack.patch?.length===0;
    let max=stack?Math.min(99,inventoryMaxStackSize(stack)):ports.defaultMaxStackSize?.(id)??1;
    for(const cell of image){
      if(!cell||cell.id!==id||!(defaults&&cell.defaults||stack&&cell.stack&&sameInventoryItem(cell.stack,stack)))continue;
      max=cell.max;const add=Math.min(count,Math.max(0,cell.max-cell.count));cell.count+=add;count-=add;if(!count)return true;
    }
    if(!Number.isSafeInteger(max)||max<1)return false;max=Math.min(max,99);
    for(const cell of image)if(cell&&cell.count===0){
      const add=Math.min(count,max);Object.assign(cell,{id,stack,count:add,defaults,max});count-=add;if(!count)return true;
    }
    return false;
  };
}
/** @param {Recipe} recipe @param {Cell[]} cells @param {Snapshot} state @param {Ports} ports */
function batchSpace(recipe,cells,state,ports){
  /** @type {Map<number,Cell[]>} */const groups=new Map();
  /** @type {Map<number,number>} */const spent=new Map();
  /** @type {Map<number,string|null>} */const returns=new Map();
  /** @type {number[]} */const normalize=[];
  let reason=/** @type {string|null} */(null);
  for(const cell of cells){
    const source=cell.source??cell.slot,input=at(state,source).stack;
    if(!input||!accepts(cell.ingredient,input)){reason='materialsUnavailable';break;}
    if(input.id==='minecraft:bundle'){reason='unsupportedCraftItem';break;}
    const rest=ports.remainder(input.id);if(rest===undefined){reason='remainderUnavailable';break;}
    returns.set(cell.slot,rest);
    if(cell.source!==null){const group=groups.get(source)??[];group.push(cell);groups.set(source,group);spent.set(source,group.length);}
  }
  const reserve=storageCapacity(state,ports,spent),extra=new Map();
  const selected=ports.selectedHotbar?.();
  const preferred=typeof selected==='number'&&Number.isInteger(selected)&&selected>=0&&selected<=8?37+selected:null;
  const held=preferred===null?null:storage(state,preferred),remaining=held&&preferred!==null?held.count-(spent.get(preferred)??0):0;
  let preferredRoom=held?.stack&&remaining>0&&held.stack.patch?.length===0?Math.min(99,inventoryMaxStackSize(held.stack))-remaining:0;
  // 产物归还先合入已有堆叠。选中格也被预留给产物时，先把原料拆成单份，让余件留在网格。
  const output=recipe.result;
  if(preferredRoom>0&&preferred!==null&&output&&sameInventoryItem(held?.stack??null,output)){
    const max=Math.min(99,inventoryMaxStackSize(output));
    let needed=output.count;
    for(const slot of storageSlots){
      if(slot>=preferred||needed<=0)break;
      const cell=storage(state,slot),count=(cell?.count??0)-(spent.get(slot)??0);
      if(count>0&&sameInventoryItem(cell?.stack??null,output))needed-=Math.max(0,max-count);
    }
    if(needed>0)preferredRoom=0;
  }
  /** @type {number|null} */let remainderSlot=null;
  for(const cell of cells){
    const id=returns.get(cell.slot);
    const item=at(state,cell.source??cell.slot);
    let kept=cell.source===null?item.count-(spent.get(cell.slot)??0):1;
    if(cell.redistribute&&kept>1){
      if(!item.stack||!reserve(item.stack.id,kept-1,item.stack)){reason??='noRemainderSpace';break;}
      normalize.push(cell.slot);kept=1;
    }
    if(!id)continue;
    if(kept>1&&item.stack?.id===id&&item.stack.patch?.length===0)continue;
    if(kept>1){
      // Inventory.add 先合入已选手位，再尝试工作台菜单无法观察的副手。
      if(held?.stack?.id===id&&preferredRoom>0){preferredRoom--;remainderSlot=preferred;}
      else{
        normalize.push(cell.slot);
        if(!item.stack||!reserve(item.stack.id,kept-1,item.stack)){reason??='remainderDestinationUnavailable';break;}
      }
    }
    add(extra,id);
  }
  for(const [id,count] of extra)if(!reserve(id,count,null))reason??='noRemainderSpace';
  if(!output||!reserve(output.id,output.count,output))reason??='noOutputSpace';
  return {groups,returns,normalize,remainderSlot,reason};
}
/** @param {Snapshot} state @param {Stack} held */
function destination(state,held){
  const max=Math.min(99,inventoryMaxStackSize(held));
  return storageSlots.find(slot=>{const s=storage(state,slot);return !!s&&s.count>0&&s.count<max&&sameInventoryItem(held,s.stack);})??
    storageSlots.find(slot=>storage(state,slot)?.count===0);
}
/** 同网格、同产物（含数量及组件）的服务端配方无法由本菜单的预览与回执区分。
 * @param {Recipe} recipe @param {readonly Readonly<Recipe>[]} recipes @param {Cell[]} cells @param {Snapshot} state */
function ambiguous(recipe,recipes,cells,state){
  const output=recipe.result;if(!output)return false;
  const grid=new Map(cells.map(cell=>[cell.slot,at(state,cell.source??cell.slot)]));
  return recipes.some(other=>other!==recipe&&(other.kind==='shaped'||other.kind==='shapeless')&&other.result?.count===output.count&&
    sameInventoryItem(output,other.result)&&placement(other,state,grid)!==null);
}

/** 空间不足时，在同一配方和材料条件内优先用完小堆。两次规划均在首击前完成。
 * @param {Recipe} recipe @param {Snapshot} state @param {number} batches @param {Ports} ports */
function planBatch(recipe,state,batches,ports){
  const cells=placement(recipe,state,undefined,batches);
  if(!cells)return null;
  const plan=batchSpace(recipe,cells,state,ports);
  if(plan.reason&&['noOutputSpace','noRemainderSpace','remainderDestinationUnavailable'].includes(plan.reason)){
    const other=placement(recipe,state,undefined,batches,true);
    if(other){
      const alternative=batchSpace(recipe,other,state,ports);
      if(!alternative.reason)return {cells:other,plan:alternative};
    }
  }
  return {cells,plan};
}

/** @typedef {{snapshot:()=>Snapshot,click:(slot:number,button:0|1,before:Snapshot,access:Access)=>Promise<Click>,
 * watchGrid:(check:(slot:number|null)=>void)=>void,wait:(probe:()=>boolean)=>Promise<boolean>}} Steps */
/** @param {Request} request @param {Context} context @param {Ports} ports @param {Steps} steps @returns {Promise<Result>} */
export async function runCrafting(request,context,ports,steps){
  const initial=steps.snapshot();
  if(!craftingWindow(initial)||!ports.current()||initial.scope.sessionRef!==context.sessionRef||
    initial.scope.epoch!==context.epoch||initial.scope.dimensionEpoch!==context.dimensionEpoch)return unavailableCraft(request,'craftingWindowUnavailable');
  if(!request.item||request.craftBatches!==undefined&&(!Number.isSafeInteger(request.craftBatches)||request.craftBatches<1)||
    request.minOutputCount!==undefined&&(!Number.isSafeInteger(request.minOutputCount)||request.minOutputCount<1)||
    request.maxExtraOutput!==undefined&&(!Number.isSafeInteger(request.maxExtraOutput)||request.maxExtraOutput<0))return unavailableCraft(request,'invalidQuantity');
  const {materials}=request,samples=ports.materialSamples;
  if(materials&&(!validCraftMaterials(materials)||Object.values(materials).some(rule=>
    rule.likeSlot!==undefined&&!samples?.has(rule.likeSlot))))return unavailableCraft(request,'materialSampleUnavailable');
  if(samples&&!craftSamplesCurrent(initial,samples))return unavailableCraft(request,'materialsChanged');
  const book=ports.recipes();
  if(!book?.received||!book.complete||book.sessionEpoch!==initial.scope.epoch||book.configurationEpoch!==initial.scope.configurationEpoch)return unavailableCraft(request,'recipesUnavailable');
  if(initial.cursor?.kind!=='empty')return unavailableCraft(request,'cursorOccupied');
  if(gridSlots.some(slot=>!['empty','resolved'].includes(initial.slots[slot]?.kind??'')))return unavailableCraft(request,'gridUnavailable');
  const available=book.recipes.filter(r=>(r.kind==='shaped'||r.kind==='shapeless')&&r.result?.id===request.item&&
    (!request.recipeId||r.id===request.recipeId));
  let reason='recipeUnavailable',requestedBatches=0;
  /** @type {{server:Recipe,filtered:Recipe}|null} */let selected=null;
  for(const recipe of available){
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return unavailableCraft(request,'expired');
    const batch=craftBatchCount(request,/** @type {Stack} */(recipe.result).count);
    if(!batch){reason='overproduction';continue;}
    const filtered=filterCraftRecipe(recipe,materials,samples);
    if(!filtered){if(reason==='recipeUnavailable')reason='materialMismatch';continue;}
    const planned=planBatch(filtered,initial,batch,ports);
    if(!planned){reason='materialsUnavailable';continue;}
    if(request.recipeId&&ambiguous(recipe,book.recipes,planned.cells,initial)){reason='ambiguousRecipe';continue;}
    if(planned.plan.reason){reason=planned.plan.reason;continue;}
    selected={server:recipe,filtered};requestedBatches=batch;break;
  }
  if(!selected)return unavailableCraft(request,reason);
  const {server:recipe,filtered}=selected,output=/** @type {Stack} */(recipe.result);
  /** @type {Click[]} */const clicks=[];
  /** @type {Map<string,number>} */const consumed=new Map(),remainders=new Map();
  let completedBatches=0,craftedCount=0,storedCount=0,changed=false,unknown=false;
  /** @type {string|null} */let reportedRecipeId=recipe.id;
  /** @param {Result['status']} status @param {string|null} why */
  const result=(status,why)=>Object.freeze({status,recipeId:reportedRecipeId,item:request.item,requestedBatches,completedBatches,craftedCount,
    storedCount,consumed:quantities(consumed),remainders:quantities(remainders),reason:why,clicks:Object.freeze(clicks)});
  /** 已确认取出的产物始终完成入包。新的备料或取成品写入仍须满足父操作的剩余需求。
   * @param {Snapshot} state */
  const canProduce=state=>!ports.canProduce||ports.canProduce(state,storedCount);
  /** @param {Snapshot} state */
  function current(state){
    if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||!ports.current()||!sameWindow(initial,state))return false;
    const live=ports.recipes();return live.received&&live.complete&&live.configurationEpoch===book.configurationEpoch&&
      live.sessionEpoch===book.sessionEpoch&&live.revision===book.revision&&live.recipes===book.recipes;
  }
  /** @param {string} why @returns {never} */
  function stop(why){throw new CraftStop(why);}
  /** @type {Map<number,State>} */const waiting=new Map();
  let remainderChanged=false;
  // 同值全量更新可以重签。只有本操作已写出的取回点击允许对应原格清空。
  steps.watchGrid(slot=>{
    if(!waiting.size||remainderChanged)return;
    try{
      const now=steps.snapshot();
      if(!sameWindow(initial,now)||now.windowRef!==initial.windowRef){remainderChanged=true;return;}
      for(const [index,expected] of waiting){
        const actual=at(now,index);
        if(sameInventoryStackState(actual,expected))continue;
        if(index===slot&&!actual.count)waiting.set(index,emptyState);
        else{remainderChanged=true;return;}
      }
    }catch{remainderChanged=true;}
  });
  /** @param {number} slot @param {0|1} button @param {Snapshot} before
   * @param {{prepare?:boolean,take?:Access['take'],batch?:Access['batch'],ready?:(state:Snapshot)=>boolean,ambiguousOutput?:boolean}} [options] */
  async function click(slot,button,before,{prepare=false,take,batch,ready,ambiguousOutput=false}={}){
    if(remainderChanged)stop('remainderChanged');
    if(!current(before))stop('craftingScopeChanged');
    const grid=gridSlots.map(index=>at(before,index));
    const allowed=(/** @type {Snapshot} */ state)=>!remainderChanged&&current(state)&&
      (!(take||prepare&&state.cursor?.kind==='empty')||canProduce(state))&&
      grid.every((s,i)=>sameInventoryStackState(s,at(state,i+1)))&&(!ready||ready(state));
    let next=await steps.click(slot,button,before,{current:allowed,take,batch});
    if(prepare&&slot>0&&!take&&next.status==='notSent'&&next.submission==='notSent'&&next.reason==='craftingPreviewChanged'&&next.before){
      const latest=steps.snapshot();
      if(onlyCraftingPreviewChanged(next.before,latest)&&allowed(latest)){
        clicks.push(next);
        next=await steps.click(slot,button,latest,{current:state=>allowed(state)&&state.stateId===latest.stateId&&
          state.cursor===latest.cursor&&state.slots.every((entry,i)=>entry===latest.slots[i])});
      }
    }
    clicks.push(next);
    if(ambiguousOutput&&(next.submission!=='notSent'||completedBatches===0))reportedRecipeId=null;
    if(next.status==='unknown'){unknown=true;stop(next.reason??'unconfirmedClick');}
    if(next.status==='notSent')stop(next.reason??'notSent');
    changed=true;ports.confirm?.(next);
    if(!next.matchesPrediction||!next.after)stop(next.reason??'serverChangedOutcome');
    return /** @type {Snapshot} */(next.after);
  }
  try{
    for(let n=0;n<requestedBatches;n++){
      let before=steps.snapshot();
      if(!current(before)||!canProduce(before))stop('craftingScopeChanged');
      if(before.cursor?.kind!=='empty')stop('cursorOccupied');
      const planned=planBatch(filtered,before,requestedBatches-n,ports);if(!planned)stop('materialsUnavailable');
      const {cells,plan:space}=planned;
      if(request.recipeId&&ambiguous(recipe,book.recipes,cells,before))stop('ambiguousRecipe');
      const {groups,returns,normalize,reason:spaceReason}=space;
      if(spaceReason)stop(spaceReason);
      let lastGridWrite=-1;
      let expectedGrid=gridSlots.map(slot=>at(before,slot));
      const gridCurrent=(/** @type {Snapshot} */ sample)=>expectedGrid.every((expected,i)=>sameInventoryStackState(expected,at(sample,i+1)));
      for(const [source,group] of groups){
        before=steps.snapshot();if(!gridCurrent(before)||before.cursor?.kind!=='empty')stop('gridChanged');
        const stock=at(before,source);if(!stock.stack||stock.count<group.length||group.some(cell=>!accepts(cell.ingredient,stock.stack)))stop('materialsChanged');
        await click(source,0,before,{prepare:true});
        if(source<10)expectedGrid[source-1]=emptyState;
        let carried=stock.count;
        for(const cell of group){
          before=steps.snapshot();if(!gridCurrent(before)||at(before,cell.slot).count||
            !sameInventoryStackState(inventoryStackState(before.cursor),{stack:stock.stack,count:carried}))stop('gridChanged');
          lastGridWrite=before.lastSequence;
          await click(cell.slot,carried===1?0:1,before,{prepare:true});carried--;
          expectedGrid[cell.slot-1]={stack:stock.stack,count:1};
        }
        if(carried){
          before=steps.snapshot();
          if(!gridCurrent(before)||at(before,source).count||!sameInventoryStackState(inventoryStackState(before.cursor),{stack:stock.stack,count:carried}))stop('sourceChanged');
          if(source<10)lastGridWrite=before.lastSequence;
          await click(source,0,before,{prepare:true});
          if(source<10)expectedGrid[source-1]={stack:stock.stack,count:carried};
        }
      }
      for(const slot of normalize){
        before=steps.snapshot();if(!gridCurrent(before)||before.cursor?.kind!=='empty')stop('gridChanged');
        const original=at(before,slot);if(!original.stack||original.count<=1)stop('gridChanged');
        await click(slot,0,before,{prepare:true});before=steps.snapshot();
        if(at(before,slot).count||!sameInventoryStackState(inventoryStackState(before.cursor),original))stop('gridChanged');
        lastGridWrite=before.lastSequence;await click(slot,1,before,{prepare:true});expectedGrid[slot-1]={stack:original.stack,count:1};
        let surplus=original.count-1;
        while(surplus){before=steps.snapshot();if(!gridCurrent(before)||!sameInventoryStackState(inventoryStackState(before.cursor),{stack:original.stack,count:surplus}))stop('sourceChanged');
          const dest=destination(before,original.stack);if(dest===undefined)stop('noRemainderSpace');
          const placed=await click(dest,0,before,{prepare:true}),left=inventoryStackState(placed.cursor).count;if(left>=surplus)stop('sourceChanged');surplus=left;}
      }
      const preview=()=>{const s=steps.snapshot();if(!current(s)||!gridCurrent(s)||!canProduce(s))stop('craftingScopeChanged');
        if(s.cursor?.kind!=='empty')stop('cursorOccupied');
        if((s.slots[0]?.source.sequence??-1)<=lastGridWrite)return false;
        const actual=at(s,0);if(!sameInventoryStackState(actual,{stack:output,count:output.count}))stop('recipeOutputMismatch');return true;};
      if(!await steps.wait(preview))stop(context.signal.aborted?'cancelled':'previewNotConfirmed');
      before=steps.snapshot();if(!preview())stop('previewNotConfirmed');
      const placedCells=cells.map(cell=>({...cell,source:null}));
      const takeFrom=before,plan=batchSpace(recipe,placedCells,before,ports),remainderSlot=plan.remainderSlot;
      if(plan.reason||plan.normalize.length)stop('remainderDestinationUnavailable');
      const ready=(/** @type {Snapshot} */ now)=>{
        const actual=batchSpace(recipe,placedCells,now,ports);
        return !actual.reason&&!actual.normalize.length&&actual.remainderSlot===remainderSlot&&
          (remainderSlot===null||now.slots[remainderSlot]===takeFrom.slots[remainderSlot]);
      };
      const take=takeReceipt(before,cells,returns,output,remainderSlot,waiting);
      const ambiguousOutput=ambiguous(recipe,book.recipes,placedCells,before);
      if(ambiguousOutput&&request.recipeId)stop('ambiguousRecipe');
      // 只有原网格、产物及余料均已确认时，前台或独立收尾才结算这一批。
      const batch=(/** @type {Snapshot} */ receipt)=>{
        for(const cell of cells){add(consumed,/** @type {Stack} */(at(takeFrom,cell.slot).stack).id);const id=returns.get(cell.slot);if(id)add(remainders,id);}
        completedBatches++;craftedCount+=inventoryStackState(receipt.cursor).count;
        return {completedBatches,craftedCount,consumed:quantities(consumed),remainders:quantities(remainders)};
      };
      const after=await click(0,0,before,{take,batch,ready,ambiguousOutput});
      batch(after);
      let remaining=output.count;
      while(remaining){
        before=steps.snapshot();if(!current(before)||!sameInventoryStackState(inventoryStackState(before.cursor),{stack:output,count:remaining}))stop('outputCursorChanged');
        const dest=destination(before,output);
        if(dest===undefined)stop('noOutputSpace');
        const placed=await click(dest,0,before),left=inventoryStackState(placed.cursor).count;
        const gained=at(placed,dest).count-at(before,dest).count;
        if(gained<=0||gained!==remaining-left)stop('outputNotStored');
        storedCount+=gained;remaining=left;
      }
      // 已确认本批的原料余件进入玩家库存后，才继续下一批。
      for(const [slot,rest] of waiting){
        before=steps.snapshot();
        if(remainderChanged||!rest.stack||rest.count!==1||!sameInventoryStackState(at(before,slot),rest))stop('remainderChanged');
        if(!current(before)||before.cursor?.kind!=='empty'||availableSpace(before,rest.stack)<rest.count)stop('noRemainderSpace');
        await click(slot,0,before);
        before=steps.snapshot();const held=inventoryStackState(before.cursor);
        if(!sameInventoryStackState(held,rest))stop('remainderChanged');
        const dest=storageSlots.find(slot=>{const s=storage(before,slot);return s?.stack&&sameInventoryItem(s.stack,rest.stack)&&s.count+rest.count<=Math.min(99,inventoryMaxStackSize(s.stack));})??
          storageSlots.find(slot=>storage(before,slot)?.count===0);
        if(dest===undefined)stop('noRemainderSpace');
        await click(dest,0,before);
        if(remainderChanged)stop('remainderChanged');
        waiting.delete(slot);
      }
    }
    return result('completed',null);
  }catch(error){
    return result(unknown?'unknown':changed?'partial':'notSent',remainderChanged?'remainderChanged':error instanceof CraftStop?error.message:'craftingUnavailable');
  }
}

import { validateArrangementLayout } from '../contracts/arrangement.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';
import { isStorageLayout, ordinarySlot } from './inventoryTransactions.js';

/** @typedef {import('../contracts/arrangement.js').ArrangeRequest} Request */
/** @typedef {import('../contracts/arrangement.js').ArrangeReason} Reason */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {{slot:number,stack:Stack|null,count:number,goal:Stack|null,wanted:number}} Cell */
/** @typedef {Readonly<{kind:'transfer'|'swap',from:number,to:number,count:number}>} ArrangementStep */
/** @typedef {{ok:true,targets:ReadonlyMap<number,State>,steps:readonly ArrangementStep[]}|
 * {ok:false,reason:Reason,slots:readonly number[]}} ArrangementPlan */

/** @param {Reason} reason @param {number[]} [slots] */
function failed(reason,slots=[]){
  return {ok:/** @type {const} */(false),reason,slots:Object.freeze([...new Set(slots)].sort((a,b)=>a-b))};
}

/** @param {Stack} stack */
function shulker(stack){return stack.id.endsWith('shulker_box');}

/** 各格的 stack 和 goal 均已按有效组件归一到同一组的代表物品。
 * @param {Cell[]} cells @param {Stack[]} groups */
function distribute(cells,groups){
  /** @type {ArrangementStep[]} */const steps=[];
  /** @param {Cell} from @param {Cell} to @param {number} count */
  function transfer(from,to,count){
    steps.push(Object.freeze({kind:'transfer',from:from.slot,to:to.slot,count}));
    to.stack=from.stack;to.count+=count;from.count-=count;
    if(!from.count)from.stack=null;
  }

  // 潜影盒先就位，防止其他物品从盒内换出时将它暂时放进盒内。
  for(const group of groups.sort((a,b)=>Number(shulker(b))-Number(shulker(a)))){
    const targets=cells.filter(c=>c.goal===group);
    for(const to of targets){
      if(to.stack===group)continue;
      const donors=cells.filter(c=>c.stack===group&&c.goal!==group);
      const from=donors.find(c=>c.goal===to.stack&&c.count===to.wanted)??donors.find(c=>c.count===to.wanted)??
        donors.find(c=>c.goal===to.stack)??donors[0];
      if(!from)break;
      if(!to.stack)transfer(from,to,from.count);
      else{
        steps.push(Object.freeze({kind:'swap',from:from.slot,to:to.slot,count:from.count}));
        [from.stack,to.stack]=[to.stack,from.stack];
        [from.count,to.count]=[to.count,from.count];
      }
    }
    // 若本组还有未就位的堆，则所有目标格已持有本组物品。总量守恒保证接收余量充足。
    for(const from of cells){
      if(from.stack!==group||from.goal===group)continue;
      for(const to of targets){
        if(!from.count)break;
        if(to.count<to.wanted)transfer(from,to,Math.min(from.count,to.wanted-to.count));
      }
    }
  }
  // 此时只剩同一组件组内的余量和缺口，每步消除至少一个余量或补齐一个目标。
  for(const from of cells){
    if(from.count<=from.wanted)continue;
    for(const to of cells){
      if(from.count===from.wanted)break;
      if(to.goal===from.stack&&to.count<to.wanted)transfer(from,to,Math.min(from.count-from.wanted,to.wanted-to.count));
    }
  }
  return Object.freeze(steps);
}

/** 仅在目标集合内计算完整的终态和可执行事务，样本始终指向排列前的物品。
 * @param {Request} input @param {Snapshot} before @returns {ArrangementPlan} */
export function planArrangement(input,before){
  if(!validateArrangementLayout(input.layout))return failed('invalidLayout');
  const layout=[...input.layout].sort((a,b)=>a.slot-b.slot);
  const slots=layout.map(t=>t.slot);
  if(input.windowRef===undefined?before.windowId!==0||before.layout.kind!=='player'||before.windowRef!=null:
    !input.windowRef||before.windowId===0||before.layout.kind==='player'||input.windowRef!==before.windowRef)return failed('windowChanged',slots);
  if(!isStorageLayout(before.layout))return failed('invalidSlots',slots);
  const invalid=slots.filter(slot=>slot>=before.layout.slotCount||!ordinarySlot(before,slot));
  if(invalid.length)return failed('invalidSlots',invalid);
  if(before.lastFullSequence===null||before.stateId===null)return failed('inventoryUnavailable',slots);
  if(!before.cursor||before.cursor.kind==='unresolved')return failed('itemStackUnavailable',slots);
  if(before.cursor.kind!=='empty')return failed('cursorOccupied',slots);

  /** @type {Map<string,Stack[]>} */const variants=new Map();
  /** @type {Map<Stack,number>} */const balance=new Map();
  /** @type {Map<number,Stack|null>} */const samples=new Map();
  /** @type {Map<number,State>} */const targets=new Map();
  /** @type {Cell[]} */const cells=[];
  /** @param {number} slot @param {Stack} stack */
  const nested=(slot,stack)=>before.layout.type==='minecraft:shulker_box'&&slot<before.layout.containerSlots&&shulker(stack);
  for(const slot of slots){
    try{
      const {stack,count}=inventoryStackState(before.slots[slot]);
      if(!stack){samples.set(slot,null);continue;}
      if(count>Math.min(99,inventoryMaxStackSize(stack)))return failed('capacityExceeded',[slot]);
      if(nested(slot,stack))return failed('unsupportedItem',[slot]);
      const items=variants.get(stack.id)??[];
      let group=items.find(value=>sameInventoryItem(value,stack));
      if(!group){group=stack;items.push(group);variants.set(stack.id,items);}
      balance.set(group,(balance.get(group)??0)+count);
      samples.set(slot,group);
    }catch{return failed('itemStackUnavailable',[slot]);}
  }
  /** @type {number[]} */const conflicts=[];
  for(const {slot,item,likeSlot,count} of layout){
    const stack=samples.get(slot)??null,initial=inventoryStackState(before.slots[slot]).count;
    /** @type {Stack|null} */let goal=null;
    if(item){
      const id=item.includes(':')?item:'minecraft:'+item;
      if(likeSlot!==undefined){
        goal=samples.get(likeSlot)??null;
        if(goal?.id!==id)return failed('itemMismatch',[slot,likeSlot]);
      }else{
        const items=variants.get(id);
        if(!items){conflicts.push(slot);continue;}
        if(items.length!==1)return failed('ambiguousItem',[slot,...slots.filter(i=>samples.get(i)?.id===id)]);
        goal=items[0];
      }
      if(count>Math.min(99,inventoryMaxStackSize(goal)))return failed('capacityExceeded',[slot]);
      if(nested(slot,goal))return failed('unsupportedItem',[slot]);
      balance.set(goal,(balance.get(goal)??0)-count);
    }
    if((stack?.id==='minecraft:bundle'||goal?.id==='minecraft:bundle')&&(stack!==goal||initial!==count))return failed('unsupportedItem',[slot]);
    cells.push({slot,stack,count:initial,goal,wanted:count});
    targets.set(slot,Object.freeze({stack:goal&&goal.count!==count?Object.freeze({...goal,count}):goal,count}));
  }
  for(const {slot,stack,goal} of cells){
    if(stack&&balance.get(stack)||goal&&balance.get(goal))conflicts.push(slot);
  }
  if(conflicts.length)return failed('quantityMismatch',conflicts);
  const steps=distribute(cells,[...balance.keys()]);
  const pending=cells.filter(c=>c.stack!==c.goal||c.count!==c.wanted);
  if(pending.length)return failed('invalidLayout',pending.map(c=>c.slot));
  return {ok:true,targets,steps};
}

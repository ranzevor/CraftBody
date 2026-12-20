import { validCrafterMode } from '../contracts/crafter.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {readonly import('../contracts/crafter.js').GridCell[]} Grid */
/** @typedef {'invalidLayout'|'invalidSlots'|'itemStackUnavailable'|'unsupportedItem'|'capacityExceeded'|'quantityMismatch'|
 * 'itemMismatch'|'ambiguousItem'|'cursorOccupied'|'inventoryUnavailable'} Reason */
/** @typedef {Readonly<{slot:number,button:0|1}>} Click */
/** @typedef {{ok:false,reason:Reason}|{ok:true,targets:readonly State[],clicks:readonly Click[]}} CrafterGridPlan */
/** @typedef {{slot:number,stack:Stack|null,count:number}} Cell */
/** @typedef {{slot:number,count:number}} Deposit */

/** @param {Stack} stack */
const limit=stack=>Math.min(99,inventoryMaxStackSize(stack));
/** @param {Cell} cell @param {Stack} stack */
const room=(cell,stack)=>!cell.stack||cell.stack===stack?limit(stack)-cell.count:0;
/** @param {Cell[]} cells @param {Stack} stack */
const storage=(cells,stack)=>cells.slice(9).reduce((sum,c)=>sum+room(c,stack),0);
/** @param {Cell} c @param {State[]} goals */
const surplus=(c,goals)=>Math.max(0,c.count-(goals[c.slot]?.stack===c.stack?goals[c.slot].count:0));

/** 一次拾取可连续放入多格。末格优先整放；余量很少时先右键退回来源，再整放末格。
 * @param {Cell} from @param {Stack} stack @param {Cell[]} cells @param {Deposit[]} deposits
 * @param {number} amount @param {number} capacity */
function pickup(from,stack,cells,deposits,amount,capacity){
  /** @type {Click[]|null} */let best=null;
  for(const button of /** @type {const} */([0,1])){
    const picked=button===0?from.count:Math.ceil(from.count/2);
    if(picked<amount||picked>capacity)continue;
    /** @type {Click[]} */const clicks=[{slot:from.slot,button}];
    let held=picked;
    for(const {slot,count} of deposits){
      if(count===held||count===room(cells[slot],stack))clicks.push({slot,button:0});
      else if(held-count===picked-amount&&held-count<count){
        while(held>count){clicks.push({slot:from.slot,button:1});held--;}
        clicks.push({slot,button:0});
      }else for(let n=0;n<count;n++)clicks.push({slot,button:1});
      held-=count;
    }
    if(held)clicks.push({slot:from.slot,button:0});
    if(!best||clicks.length<best.length)best=clicks;
  }
  return best;
}

/** 从机器取出时，独立收尾必须能把光标整份放进当时的背包。
 * @param {Cell[]} cells @param {Cell} from @param {Deposit[]} destinations @param {Click[]} clicks */
function transfer(cells,from,destinations,clicks){
  const stack=from.stack;if(!stack)return false;
  let left=Math.min(from.count,destinations.reduce((sum,d)=>sum+d.count,0));
  while(left>0){
    const capacity=from.slot<9?storage(cells,stack):from.count,half=Math.ceil(from.count/2);
    if(capacity<half)return false;
    let amount=left;
    if(capacity<from.count&&left>half){
      // 若本轮归包 n 件，下一轮仍需能容纳 ceil((原堆-n)/2) 件。
      amount=destinations[0].slot<9?half:Math.min(half,2*capacity-from.count);
      if(amount<1)return false;
    }
    /** @type {Deposit[]} */const deposits=[];
    let pending=amount;
    for(const d of destinations){
      if(!pending)break;
      const count=Math.min(pending,d.count);if(!count)continue;
      deposits.push({slot:d.slot,count});pending-=count;d.count-=count;
    }
    const route=pickup(from,stack,cells,deposits,amount,capacity);
    if(!route)return false;
    clicks.push(...route);
    from.count-=amount;if(!from.count)from.stack=null;
    for(const {slot,count} of deposits){cells[slot].stack=stack;cells[slot].count+=count;}
    left-=amount;
  }
  return true;
}

/** 可直接就位的机器余料优先，背包原料按小堆优先腾位。相同原料的多个缺口合并拾取。
 * @param {Cell[]} cells @param {State[]} goals @param {Click[]} clicks */
function fill(cells,goals,clicks){
  const sources=[...cells.slice(0,9),...cells.slice(9).sort((a,b)=>a.count-b.count)];
  for(const from of sources){
    const stack=from.stack;let left=surplus(from,goals);
    if(!stack||!left||from.slot<9&&storage(cells,stack)<Math.ceil(from.count/2))continue;
    /** @type {Deposit[]} */const deposits=[];
    for(let slot=0;slot<9&&left;slot++){
      const cell=cells[slot],goal=goals[slot];
      if(goal.stack!==stack||cell.stack&&cell.stack!==stack||cell.count>=goal.count)continue;
      const count=Math.min(left,goal.count-cell.count);
      deposits.push({slot,count});left-=count;
    }
    if(deposits.length&&transfer(cells,from,deposits.sort((a,b)=>a.count-b.count),clicks))return true;
  }
  return false;
}

/** 先合入同组件堆，最后才用空格。压缩背包时只允许合并本次配料且必须腾出原格。
 * @param {Cell[]} cells @param {Cell} from @param {number} amount */
function returns(cells,from,amount){
  const stack=from.stack;
  /** @type {Deposit[]} */const deposits=[];
  if(stack)for(const cell of cells.slice(9).sort((a,b)=>b.count-a.count)){
    if(cell===from||from.slot>=9&&!cell.stack)continue;
    const count=Math.min(amount,room(cell,stack));if(!count)continue;
    deposits.push({slot:cell.slot,count});amount-=count;
    if(!amount)return deposits;
  }
  return null;
}

/** 空位紧张时，取回顺序会决定能否随后投料腾位。仅在有多个可清理格时尝试不同顺序。
 * @param {Cell[]} cells @param {State[]} goals @param {Click[]} clicks @param {Stack[]} groups
 * @param {Set<Stack>} relevant @param {Set<string>} seen @returns {Cell[]|null} */
function arrange(cells,goals,clicks,groups,relevant,seen){
  while(fill(cells,goals,clicks)){}
  if(goals.every((goal,i)=>cells[i].stack===goal.stack&&cells[i].count===goal.count))return cells;
  const codes=cells.map(c=>c.stack?groups.indexOf(c.stack)*100+c.count:0);
  const key=[...codes.slice(0,9),...codes.slice(9).sort((a,b)=>a-b)].join(',');
  if(seen.has(key))return null;
  seen.add(key);
  const sources=cells.filter(c=>c.stack&&relevant.has(c.stack)&&surplus(c,goals)>0);
  for(const from of sources){
    const deposits=returns(cells,from,surplus(from,goals));if(!deposits)continue;
    const next=cells.map(c=>({...c})),start=clicks.length;
    if(transfer(next,next[from.slot],deposits,clicks)){
      const done=arrange(next,goals,clicks,groups,relevant,seen);
      if(done)return done;
    }
    clicks.length=start;
    if(from.slot>=9)break;
  }
  // 原堆 n、可归还容量 c：右键半取也放不下时，先借同组件 n-2c 件。
  // 此时原堆为 2(n-c)，半取所需的 n-c 格容量正好由背包提供。
  for(const from of sources){
    const stack=from.stack;
    if(!stack||from.slot>=9||goals[from.slot].stack!==stack)continue;
    const capacity=storage(cells,stack),excess=surplus(from,goals);
    const borrow=from.count-2*capacity;
    if(borrow<=0||capacity<excess||from.count+borrow>limit(stack))continue;
    const next=cells.map(c=>({...c})),start=clicks.length;
    let left=borrow;
    for(const supply of next.slice(9)){
      if(!left)break;
      if(supply.stack!==stack)continue;
      const count=Math.min(left,supply.count);
      if(!transfer(next,supply,[{slot:from.slot,count}],clicks))break;
      left-=count;
    }
    if(!left){
      const source=next[from.slot],deposits=returns(next,source,excess+borrow);
      if(deposits&&transfer(next,source,deposits,clicks)){
        const done=arrange(next,goals,clicks,groups,relevant,seen);
        if(done)return done;
      }
    }
    clicks.length=start;
  }
  return null;
}

/** 初始样本只绑定有效组件，不绑定后续槽号。第 45 格是预览，始终不进入库存。
 * @param {Grid} grid @param {View} view @returns {CrafterGridPlan} */
export function planCrafterGrid(grid,view){
  if(!validCrafterMode({grid})){
    const badSample=Array.isArray(grid)&&grid.length===9&&grid.some(row=>row?.likeSlot!==undefined&&
      (!Number.isInteger(row.likeSlot)||row.likeSlot<0||row.likeSlot>44));
    return {ok:false,reason:badSample?'invalidSlots':'invalidLayout'};
  }
  if(view.layout.kind!=='menu'||view.layout.type!=='minecraft:crafter_3x3'||view.layout.playerSlotOffset!==9||
    view.layout.containerSlots!==9||view.layout.slotCount!==46||view.slots.length!==46||view.windowId<=0||
    view.stateId===null||view.lastFullSequence===null||!view.cursor)return {ok:false,reason:'inventoryUnavailable'};
  if(view.cursor.kind==='unresolved')return {ok:false,reason:'itemStackUnavailable'};
  if(view.cursor.kind!=='empty')return {ok:false,reason:'cursorOccupied'};
  /** @type {Cell[]} */const cells=[];
  /** @type {Stack[]} */const groups=[];
  /** @type {Map<Stack,number>} */const balance=new Map();
  /** @type {Set<Stack>} */const relevant=new Set();
  try{
    for(let slot=0;slot<45;slot++){
      const {stack,count}=inventoryStackState(view.slots[slot]);
      if(!stack){cells.push({slot,stack:null,count:0});continue;}
      if(count>limit(stack))return {ok:false,reason:'capacityExceeded'};
      let group=groups.find(other=>sameInventoryItem(other,stack));
      if(!group){group=stack;groups.push(group);}
      cells.push({slot,stack:group,count});
      balance.set(group,(balance.get(group)??0)+count);
    }
  }catch{return {ok:false,reason:'itemStackUnavailable'};}
  /** @type {State[]} */const goals=[];
  for(let slot=0;slot<9;slot++){
    const row=grid[slot];
    if(row===null){goals.push({stack:null,count:0});continue;}
    const {item,count,likeSlot}=row,id=item.includes(':')?item:'minecraft:'+item;
    const variants=groups.filter(g=>g.id===id);
    if(likeSlot===undefined&&variants.length>1)return {ok:false,reason:'ambiguousItem'};
    const stack=likeSlot===undefined?variants[0]:cells[likeSlot].stack;
    if(!stack||stack.id!==id)return {ok:false,reason:likeSlot===undefined?'quantityMismatch':'itemMismatch'};
    if(count>limit(stack))return {ok:false,reason:'capacityExceeded'};
    goals.push({stack,count});
    balance.set(stack,(balance.get(stack)??0)-count);
  }
  for(const [i,goal] of goals.entries()){
    const current=cells[i];
    if(goal.stack===current.stack&&goal.count===current.count)continue;
    if(goal.stack?.id==='minecraft:bundle'||current.stack?.id==='minecraft:bundle')return {ok:false,reason:'unsupportedItem'};
    if(goal.stack)relevant.add(goal.stack);
    if(current.stack)relevant.add(current.stack);
  }
  let needed=cells.slice(9).filter(c=>c.stack&&!relevant.has(c.stack)).length;
  for(const [stack,count] of balance){
    if(count<0)return {ok:false,reason:'quantityMismatch'};
    if(relevant.has(stack))needed+=Math.ceil(count/limit(stack));
  }
  if(needed>36)return {ok:false,reason:'capacityExceeded'};
  /** @type {Click[]} */const clicks=[];
  const result=arrange(cells,goals,clicks,groups,relevant,new Set());
  if(!result)return {ok:false,reason:'capacityExceeded'};
  const targets=result.map(({stack,count})=>Object.freeze({stack:stack&&stack.count!==count?Object.freeze({...stack,count}):stack,count}));
  return {ok:true,targets:Object.freeze(targets),clicks:Object.freeze(clicks.map(click=>Object.freeze(click)))};
}

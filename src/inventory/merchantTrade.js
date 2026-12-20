import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { menuStack, sameMerchantWindow, sameGoods, tradeTransition } from './merchantMenu.js';

/** @typedef {import('../contracts/merchant.js').Trade} Trade */
/** @typedef {import('../contracts/merchant.js').Goods} Goods */
/** @typedef {import('../contracts/entity-care.js').EntityData} Data */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickSubmission} Submission */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').CraftClickAccess & {trade?:ReturnType<typeof tradeTransition>}} Access */
/** @typedef {{current:()=>boolean,standard:(item:string)=>State['stack'],confirm:(click:Click)=>void,
 * deferChoice?:(effect:object,read:()=>number|null,claim:()=>void)=>void,
 * sendChoice:import('../contracts/inventory-transaction.js').SendMenuChoice,confirmChoice:(effect:object,revision:number)=>boolean}} TradePorts */
/** @typedef {{snapshot:()=>Snapshot,claim:(state:Snapshot)=>void,wait:(probe:()=>boolean)=>Promise<boolean>,
 * choose:(before:Snapshot,index:number,start:()=>void)=>Promise<Submission>,
 * click:(before:Snapshot,slot:number,access:Access)=>Promise<Click>,watch:(check:(()=>void)|null)=>void}} Steps */

/** @param {Snapshot} view @param {State} wanted @param {number} [payment] */
function count(view,wanted,payment){
  if(!wanted.stack)return 0;
  let total=0;
  for(let i=3;i<39;i++){
    const row=inventoryStackState(view.slots[i]);
    if(row.stack?.id!==wanted.stack.id)continue;
    if(!sameGoods(row,wanted)){
      if(payment!==undefined)return -1;
      continue;
    }
    total+=row.count;
  }
  if(payment!==undefined){
    const paid=menuStack(view,payment);
    if(paid.count&&!sameGoods(paid,wanted))return -1;
    total+=paid.count;
  }
  return total;
}

/** 成交前独立预留所得容量，不把自动填入支付格腾出的空间同时许给找回的材料和产物。
 * @param {Snapshot} view @param {State} output */
function capacity(view,output){
  if(!output.stack)return 0;
  const limit=inventoryMaxStackSize(output.stack);
  let room=0;
  for(let i=3;i<39;i++){
    const dest=inventoryStackState(view.slots[i]);
    if(!dest.stack||sameGoods(dest,output))room+=limit-dest.count;
  }
  return room;
}

/** @param {Snapshot} before @param {Snapshot} now */
function unchanged(before,now){
  return sameMerchantWindow(before,now)&&before.cursor===now.cursor&&before.slots.every((cell,i)=>now.slots[i]===cell);
}

/** @param {Snapshot} before @param {readonly State[]} costs @param {State} output @param {TradePorts} ports @param {Steps} steps
 * @param {number} index */
async function select(before,costs,output,ports,steps,index){
  const totals=costs.map((value,i)=>count(before,value,i));
  const full=costs.map((v,i)=>v.stack?Math.min(totals[i],inventoryMaxStackSize(v.stack)):0);
  if(full.some((n,i)=>n<costs[i].count))return 'materials';
  let started=false,conflict=false;
  const floor=before.lastSequence;
  const previous=costs.map((_,i)=>menuStack(before,i).count);
  const advanced=new Set(),cleared=new Set();
  // 服务端按原背包内容填充报价，不能用另一窗口的预览或仅有报价刷新确认。
  function ready(){
    try{
      const now=steps.snapshot();
      if(!sameMerchantWindow(before,now)||now.cursor?.kind!=='empty')return conflict=true;
      if(!started)return false;
      for(let i=3;i<39;i++){
        if(before.slots[i]===now.slots[i])continue;
        const from=inventoryStackState(before.slots[i]),to=inventoryStackState(now.slots[i]);
        if(sameInventoryStackState(from,to))continue;
        if(!costs.some(c=>c.stack&&(!from.count||sameGoods(c,from))&&(!to.count||sameGoods(c,to))))return conflict=true;
      }
      const preview=menuStack(now,2);
      if(preview.count&&(!sameGoods(output,preview)||preview.count!==output.count))return conflict=true;
      let complete=preview.count===output.count&&(now.slots[2]?.source.sequence??0)>floor;
      if(complete)advanced.add(2);
      else if(advanced.has(2))return conflict=true;
      for(let i=0;i<2;i++){
        const seen=menuStack(now,i);
        if(seen.count&&!sameGoods(seen,costs[i]))return conflict=true;
        const fresh=(now.slots[i]?.source.sequence??0)>floor;
        if(seen.count===full[i]&&fresh)advanced.add(i);
        else if(advanced.has(i))return conflict=true;
        else if(!seen.count)cleared.add(i);
        else if(seen.count!==previous[i]||cleared.has(i))return conflict=true;
        if(seen.count!==full[i]||count(now,costs[i],i)!==totals[i]||full[i]!==previous[i]&&!fresh)complete=false;
      }
      return complete;
    }catch{return conflict=true;}
  }
  steps.watch(()=>{ready();});
  try{
    const sent=await steps.choose(before,index,()=>{started=true;});
    if(sent.status==='notSent')return 'notSent';
    if(!started||!sent.effectRef)return 'unconfirmed';
    const read=()=>ready()&&!conflict?steps.snapshot().lastSequence:null;
    const claim=()=>steps.claim(steps.snapshot());
    if(sent.status==='sent')await steps.wait(()=>!ports.current()||ready());
    const revision=read();
    if(revision===null){
      if(!conflict)ports.deferChoice?.(sent.effectRef,read,claim);
      return 'unconfirmed';
    }
    if(!ports.confirmChoice(sent.effectRef,revision))return 'unconfirmed';
    claim();
    return sent.status==='sent'&&ports.current()?null:'stopped';
  }finally{steps.watch(null);}
}

/** @param {Snapshot} before @param {State} output @param {TradePorts} ports @param {Steps} steps */
async function storeOutput(before,output,ports,steps){
  let conflict=false;
  function observe(){
    try{
      const current=steps.snapshot();
      if(!sameMerchantWindow(before,current)||[0,1,2].some(i=>
        !sameInventoryStackState(menuStack(before,i),menuStack(current,i))))conflict=true;
    }catch{conflict=true;}
  }
  steps.watch(observe);
  try{
    observe();
    return !conflict&&await placeOutput(before,output,{...ports,current:()=>!conflict&&ports.current()},steps)&&!conflict;
  }finally{steps.watch(null);}
}

/** @param {Snapshot} before @param {State} output @param {TradePorts} ports @param {Steps} steps */
async function placeOutput(before,output,ports,steps){
  const stored=count(before,output);
  let current=before;
  for(const allowEmpty of [false,true]){
    for(let i=3;i<39;i++){
      const held=inventoryStackState(current.cursor),dest=inventoryStackState(current.slots[i]);
      if(!held.stack||!sameGoods(held,output)||!ports.current())return false;
      if((dest.stack===null)!==allowEmpty||dest.stack&&!sameGoods(dest,held)||dest.count>=inventoryMaxStackSize(held.stack))continue;
      const step=current;
      const click=await steps.click(step,i,{current:now=>ports.current()&&unchanged(step,now)});
      if(click.status!=='confirmed'||!click.matchesPrediction||!click.after)return false;
      ports.confirm(click);
      current=click.after;
      if(current.cursor?.kind==='empty')return count(current,output)===stored+output.count;
    }
  }
  return false;
}

/** 每次仅左击一次成品。未决点击不再选价或取物。
 * @param {Trade} request @param {Data} data @param {TradePorts} ports @param {Steps} steps */
export async function runTrade(request,data,ports,steps){
  const {offer}=request.quote;
  const {tradeExecutions:times}=request;
  const {first,second,output:goods}=offer,price=first.count+(second?.count??0);
  if(times>offer.remaining||offer.disabled)return 'stock';
  if(price*times>request.maxInputCount)return 'budget';
  if(first.item===second?.item||first.item===goods.item||second?.item===goods.item)return 'unsupported';
  /** @param {Goods|null} row @returns {State} */
  const standard=row=>({stack:row&&ports.standard(row.item),count:row?.count??0});
  const costs=[standard(first),standard(second)],output=standard(goods);
  if([...costs,output].some(v=>v.count&&(!v.stack||inventoryMaxStackSize(v.stack)<v.count)))return 'unsupported';
  const base=steps.snapshot();
  if(!ports.current()||!sameMerchantWindow(base,base)||base.cursor?.kind!=='empty'||
    [0,1,2].some(i=>menuStack(base,i).count))return 'windowChanged';
  const stock=costs.map((v,i)=>count(base,v,i)),have=count(base,output);
  if(stock.some((n,i)=>n<costs[i].count*times))return 'materials';
  if(capacity(base,output)<output.count*times)return 'space';
  const funded=(/** @type {Snapshot} */ now)=>sameMerchantWindow(base,now)&&now.cursor?.kind==='empty'&&
    costs.every((v,i)=>count(now,v,i)===stock[i]-v.count*data.confirmedCount)&&
    count(now,output)===have+output.count*data.confirmedCount;
  while(data.confirmedCount<times){
    if(!ports.current())return 'stopped';
    let before=steps.snapshot();
    if(!funded(before))return 'windowChanged';
    if(!menuStack(before,2).count){
      const failed=await select(before,costs,output,ports,steps,offer.index);
      if(failed)return failed;
      before=steps.snapshot();
    }
    if(!ports.current()||!funded(before)||!sameInventoryStackState(menuStack(before,2),output)||
      !sameGoods(menuStack(before,2),output)||costs.some((c,i)=>{
        const paid=menuStack(before,i);
        return paid.count<c.count||!sameGoods(paid,c);
      }))return 'priceChanged';
    const trade=tradeTransition(before,costs,output,offer.remaining-data.confirmedCount);
    const taken=await steps.click(before,2,{trade,take:trade.take,current:now=>ports.current()&&unchanged(before,now)});
    if(taken.status==='notSent')return 'notSent';
    data.sentToServer=(data.sentToServer||taken.submission==='sent')?true:null;
    if(taken.status!=='confirmed'||!taken.matchesPrediction||!taken.after){
      data.changed=null;data.consumedCount=null;
      return 'unconfirmed';
    }
    data.sentToServer=true;
    data.changed=true;
    data.confirmedCount++;
    data.consumedCount=data.confirmedCount*price;
    ports.confirm(taken);
    if(!await storeOutput(taken.after,output,ports,steps)||!funded(steps.snapshot()))return 'unconfirmed';
  }
  return null;
}

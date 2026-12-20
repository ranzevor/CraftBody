import { validCrafterSettings } from '../contracts/workstation-settings.js';
import { inventoryStackState, sameInventoryStackState } from './inventoryItem.js';
import { planCrafterGrid } from './crafterGrid.js';
import { validCrafterSlots } from '../contracts/crafter.js';

/** @typedef {import('../contracts/crafter.js').CrafterRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/crafter.js').Reason} Reason */
/** @typedef {Readonly<{index:number,enabled:boolean,before:View,current:()=>boolean,begin:()=>void}>} Change */
/** @typedef {{context:Context,lease:Lease,change:Change,claimed:boolean}} Grant */
/** @type {WeakMap<object,Grant>} */const changes=new WeakMap();

/** 只使用当前代次的空槽。属性 0 至 8 记录停用位，9 表示供电。
 * @param {View} view */
export function crafterSettings(view){
  if(view.layout.type!=='minecraft:crafter_3x3'||view.layout.playerSlotOffset!==9||view.layout.containerSlots!==9||
     view.layout.slotCount!==46||view.slots.length!==46||!view.windowRef||view.windowId<=0||view.lastFullSequence===null||
     view.stateId===null||view.properties?.length!==10)return null;
  const values=Array(10).fill(-1);
  for(const {property,value} of view.properties){
    if(!Number.isInteger(property)||property<0||property>9||values[property]!==-1||value!==0&&value!==1)return null;
    values[property]=value;
  }
  for(let i=0;i<9;i++){
    const row=view.slots[i],source=row?.source;
    if(!row||!source||source.slot!==i||source.windowId!==view.windowId||source.sequence>view.lastSequence||
       !(source.kind==='windowItems'&&source.sequence===view.lastFullSequence||
         source.kind==='setSlot'&&source.sequence>view.lastFullSequence))return null;
  }
  return {enabled:values.slice(0,9).map(value=>value===0),powered:values[9]===1};
}

/** 只读本次窗口的九格和预览。预览独立于原料与背包，不计作产出。
 * @param {View} view @param {View} received @returns {import('../contracts/workstation-settings.js').CrafterSettings|null} */
export function readCrafterSettings(view,received){
  const settings=crafterSettings(view);
  if(!settings||received.scope!==view.scope||received.generation!==view.generation||
     received.windowRef!==view.windowRef||received.windowId!==view.windowId||received.layout.type!==view.layout.type||
     received.lastFullSequence!==view.lastFullSequence||view.cursor?.kind!=='empty')return null;
  /** @param {number} index */
  function item(index){
    const slot=view.slots[index],source=slot?.source;
    if(slot!==received.slots[index]||!source||source.kind!=='windowItems'||source.slot!==index||
      source.sequence!==view.lastFullSequence||source.windowId!==view.windowId)throw new Error('合成器槽位已改变。');
    const {stack}=inventoryStackState(slot);
    if(!stack)return null;
    if(!Array.isArray(stack.patch))throw new Error('合成器物品组件未同步。');
    return {item:stack.id,count:stack.count,hasComponentChanges:stack.patch.length>0};
  }
  try{
    const grid=Array.from({length:9},(_,i)=>item(i));
    const disabledSlots=settings.enabled.flatMap((enabled,i)=>enabled?[]:[i]);
    const value={grid,disabledSlots,powered:settings.powered,preview:item(45)};
    return validCrafterSettings(value)?value:null;
  }catch{return null;}
}

/** @param {object} proof @param {Context} context @param {Lease} lease */
export function takeCrafterChange(proof,context,lease){
  const row=changes.get(proof);
  if(!row||row.claimed||row.context!==context||row.lease!==lease)return null;
  row.claimed=true;
  return row.change.current()?row.change:null;
}

/** @typedef {{snapshot:()=>View|null,valid:()=>boolean,watch:(check:()=>void)=>()=>void,
 * wait:(check:()=>boolean)=>Promise<boolean>,send:import('../contracts/inventory-transaction.js').SendMenuChoice,
 * grid?:(request:import('./crafterTransfer.js').Request)=>Promise<import('./crafterTransfer.js').Result>,
 * confirm:(effect:object,revision:number)=>boolean,defer:(effect:object,read:()=>number|null,accepted:()=>void)=>void}} Ports */

/** 只配置请求中声明的槽位。预检所有停用目标，按服务端属性逐项推进。
 * @param {Request} request @param {Context} context @param {Lease} lease @param {View} start @param {Ports} ports */
async function configureSlots(request,context,lease,start,ports){
  const indices=Object.keys(request.slots).map(Number);
  /** @type {number[]} */const changed=[];
  /** @type {boolean|null} */let sent=false;
  const settings=crafterSettings(start);
  const enabled=/** @type {boolean[]|undefined} */(settings?.enabled);
  /** @type {Reason|null} */let failure=null;
  let trusted=!!enabled;
  /** @param {Reason|null} reason @param {boolean} [unknown] */
  function finish(reason,unknown=false){
    function data(){
      const remaining=trusted&&enabled?indices.filter(index=>enabled[index]!==request.slots[index]):null;
      return {requestedSlots:indices.length,matchedSlots:remaining?indices.length-remaining.length:null,
        remainingSlots:remaining,changedSlots:[...changed],sentToServer:sent,reason,message:null};
    }
    return {reason,unknown,data};
  }
  if(!validCrafterSlots(request.slots))return finish('invalidLayout');
  if(!enabled||!settings)return finish('inventoryUnavailable');
  if(settings.powered)return finish('invalidLayout');
  if(start.cursor?.kind!=='empty')return finish('cursorOccupied');
  for(const index of indices){
    const slot=start.slots[index];
    if(!slot||slot.kind==='unresolved')return finish('itemStackUnavailable');
    if(!request.slots[index]&&slot.kind!=='empty')return finish('invalidSlots');
  }
  /** @type {{index:number,started:boolean,seen:boolean,sequence:number}|null} */
  let pending=null;
  /** @param {Reason} reason */
  function conflict(reason){
    failure??=reason;trusted=false;
    throw new Error('自动合成器的原料或设置已改变。');
  }
  function read(){
    if(failure)throw new Error('当前访问已失效。');
    const now=ports.snapshot();
    if(!now||now.windowId!==start.windowId||now.windowRef!==start.windowRef||now.generation!==start.generation||
       now.scope!==start.scope)return conflict('windowChanged');
    const current=crafterSettings(now);
    if(!current||current.powered||now.cursor!==start.cursor||now.lastFullSequence!==start.lastFullSequence||
       now.slots.some((entry,i)=>i!==45&&entry!==start.slots[i]))return conflict('inventoryChanged');
    for(let i=0;i<9;i++){
      if(pending?.started&&i===pending.index&&current.enabled[i]===request.slots[i]&&now.lastSequence>pending.sequence)
        pending.seen=true;
      else if(current.enabled[i]!==enabled?.[i]||pending?.index===i&&pending.seen)return conflict('inventoryChanged');
    }
    return now;
  }
  const stop=ports.watch(()=>{try{read();}catch{failure??='inventoryChanged';}});
  const interrupted=()=>context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':context.signal.aborted?'cancelled':'controlUnavailable';
  try{
    for(const index of indices){
      const before=read();
      if(!before||!ports.valid())return finish(failure??interrupted());
      const value=request.slots[index];
      if(enabled[index]===value)continue;
      if(before.slots[index]?.kind!=='empty')return finish('invalidSlots');
      const draft={index,started:false,seen:false,sequence:before.lastSequence};
      pending=draft;
      const proof=Object.freeze({});
      const current=()=>{
        if(!changes.has(proof)||pending!==draft||draft.started||failure||!ports.valid())return false;
        const now=read();
        return !!now&&now.stateId===before.stateId&&now.slots[index]===before.slots[index];
      };
      const begin=()=>{
        if(!current())throw new Error('合成器选项在发送前变化。');
        draft.started=true;
      };
      changes.set(proof,{context,lease,claimed:false,change:Object.freeze({index,enabled:value,before,current,begin})});
      let receipt;
      try{receipt=await ports.send(proof,context,lease);}
      catch{trusted=false;sent=sent||null;return finish('unconfirmed',true);}
      finally{changes.delete(proof);}
      if(receipt.status==='notSent'){
        if(draft.seen){trusted=false;return finish('inventoryChanged');}
        return finish(failure??interrupted());
      }
      sent=receipt.status==='sent'||sent?true:null;
      trusted=false;
      const effect=receipt.effectRef;
      if(!draft.started||!effect)return finish('unconfirmed',true);
      const revision=()=>{
        const view=read();
        return view&&draft.seen?view.lastSequence:null;
      };
      const accepted=()=>{
        enabled[index]=value;changed.push(index);trusted=true;sent=true;pending=null;
      };
      const ready=()=>{if(!ports.valid())throw new Error('合成器操作已停止。');return revision()!==null;};
      let confirmed=false;
      try{confirmed=await ports.wait(ready);}catch{}
      if(!confirmed){
        if(!failure&&(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)){
          ports.defer(effect,revision,accepted);
          return finish(interrupted(),true);
        }
        return finish(failure??'unconfirmed',true);
      }
      const at=revision();
      if(at===null||!ports.confirm(effect,at))return finish('unconfirmed',true);
      accepted();
    }
    read();
    return finish(null);
  }catch{
    trusted=false;
    return finish(failure??'inventoryChanged',!!pending?.started);
  }finally{stop();}
}

/** 整盘请求先核对所有原料和回收空间。启用需放料的格，完成布料后再停用指定的空格。
 * @param {Request} request @param {Context} context @param {Lease} lease @param {View} start @param {Ports} ports */
export async function configureCrafter(request,context,lease,start,ports){
  const {grid,slots}=request;
  if(!grid)return configureSlots(request,context,lease,start,ports);
  /** @typedef {Pick<import('./crafterTransfer.js').Result,'sentToServer'|'changedSlots'>} Changes */
  /** @type {Array<()=>Changes>} */const phases=[];
  /** @type {number[]|null} */let unfinished=null;
  /** @param {Reason|null} reason @param {boolean} [unknown] */
  function finish(reason,unknown=false){
    function data(){
      const rows=phases.map(read=>read());
      const changedSlots=[...new Set(rows.flatMap(row=>row.changedSlots))].sort((a,b)=>a-b);
      const sentToServer=rows.some(row=>row.sentToServer)?true:rows.some(row=>row.sentToServer===null)?null:false;
      const remainingSlots=reason===null?[]:unfinished;
      return {requestedSlots:9,matchedSlots:remainingSlots?9-remainingSlots.length:null,remainingSlots,
        changedSlots,sentToServer,reason,message:null};
    }
    return {reason,unknown,data};
  }
  if(!ports.grid)return finish('controlUnavailable');
  const settings=crafterSettings(start);
  if(!settings)return finish('inventoryUnavailable');
  if(settings.powered)return finish('invalidLayout');
  const plan=planCrafterGrid(grid,start);
  if(!plan.ok)return finish(plan.reason);
  const enabled=settings.enabled.slice();
  const intended=enabled.map((original,i)=>slots[i]??original);
  if(grid.some((item,i)=>item&&!intended[i]))return finish('invalidSlots');
  let view=start;
  /** @param {boolean} value */
  async function switches(value){
    const selected=Object.fromEntries(Object.entries(slots).filter(([k,v])=>v===value&&enabled[Number(k)]!==v));
    if(!Object.keys(selected).length)return null;
    const result=await configureSlots({...request,slots:selected},context,lease,view,ports);
    phases.push(result.data);
    if(result.reason)return finish(result.reason,result.unknown);
    for(const key of Object.keys(selected))enabled[Number(key)]=value;
    const now=ports.snapshot(),confirmed=now&&crafterSettings(now);
    if(!now||!confirmed||confirmed.powered||confirmed.enabled.some((state,i)=>state!==enabled[i])||
       now.cursor!==view.cursor||now.slots.some((entry,i)=>i!==45&&entry!==view.slots[i]))return finish('inventoryChanged');
    view=now;
    return null;
  }
  const first=await switches(true);
  if(first)return first;
  let moving=false;
  try{
    moving=true;
    const result=await ports.grid({grid,before:view});
    moving=false;
    phases.push(()=>result);
    if(result.reason||result.unknown){
      if(!result.unknown&&result.remainingSlots){
        const remaining=result.remainingSlots;
        unfinished=intended.flatMap((value,i)=>value!==enabled[i]||remaining.includes(i)?[i]:[]);
      }
      return finish(result.reason??'unconfirmed',result.unknown);
    }
    const now=ports.snapshot(),confirmed=now&&crafterSettings(now);
    if(!now||!confirmed||confirmed.powered||confirmed.enabled.some((state,i)=>state!==enabled[i])||
      now.cursor?.kind!=='empty'||plan.targets.some((state,i)=>!sameInventoryStackState(state,inventoryStackState(now.slots[i]))))
      return finish('inventoryChanged');
    view=now;
    const last=await switches(false);
    if(last)return last;
    if(!ports.valid())return finish(context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':
      context.signal.aborted?'cancelled':'controlUnavailable');
    return finish(null);
  }catch{
    if(moving)phases.push(()=>({sentToServer:null,changedSlots:[]}));
    return finish('unconfirmed',true);
  }
}

import { checkDrop } from './drop.js';
import { crafterSettings } from './crafter.js';
import { runCrafterGrid, gridFailure } from './crafterTransfer.js';
import { currentPayment,merchantWindow,sameMerchantWindow } from './merchantMenu.js';
import { runTrade } from './merchantTrade.js';
import { runStonecutting } from './stonecutting.js';
import { stonecutterWindow, currentCutInput, cutTransition } from './stonecutterMenu.js';
import { craftingWindow, onlyCraftingPreviewChanged, runCrafting, unavailableCraft } from './crafting.js';
import { furnaceWindow, isFurnaceType, runFurnaceTransfer, unavailableFurnace } from './furnace.js';
import { createWorkstationRecovery } from './workstationRecovery.js';
import { readDataRecord } from '../contracts/data-record.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').EquipmentAccess} EquipmentAccess */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickPrediction} Prediction */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Result */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickSubmission} Submission */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryRecoveryResult} RecoveryResult */
/** @typedef {import('./merchantTrade.js').Access} CraftAccess */
/** @typedef {import('../contracts/inventory-transaction.js').FurnaceClickAccess} FurnaceAccess */
/** @typedef {Readonly<{plan:import('./drop.js').DropPlan,onWriting:(current:Snapshot)=>string|null}>} DropAccess */
/** @typedef {{drop?:true,transition?:(state:Snapshot)=>boolean,take?:CraftAccess['take'],batch?:CraftAccess['batch'],instantFurnace?:boolean,previewMayStay?:boolean,quickMove?:true,owner:object,context:Context,lease:Lease,before:Snapshot,slot:number,button:0|1,prediction:Prediction,
 * resolve:(result:Result)=>void,armed:boolean,sendSequence:number,submission:'sent'|'notSent'|'unknown'|null,
 * latest:Snapshot|null,effectRef:object|null,sendReceipt:Submission|null,confirmed:Result|null,cancelTimer:()=>void,removeAbort:()=>void}} PendingClick */
/** @typedef {{claim:object,context:Context,lease:Lease,before:Snapshot,from:number,to:number,kind:'transfer'|'swap',equipment?:EquipmentAccess,logicalFrom:number,logicalTo:number,requested:number,entries:PendingClick[],result:Promise<RecoveryResult>|null,closed:boolean}} Recovery */

/** @type {WeakMap<object,{before:Snapshot,slot:number,button:0|1,quickMove?:true,context:Context,lease:Lease,current:()=>boolean}>} */const issuedWorkstationClicks=new WeakMap();
/** @param {object} fence @param {import('../contracts/inventory-transaction.js').InventoryClickCommand} command @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-window.js').WindowSnapshot|null} window */
function qualifiesWorkstationClick(fence,command,context,lease,window){
  const grant=issuedWorkstationClicks.get(fence),opened=window?.window;
  const own=grant?.before.scope,s=window?.scope;
  return !!grant&&!!opened&&!!own&&!!s&&opened.layout.type===grant.before.layout.type&&s.sessionRef===own.sessionRef&&s.epoch===own.epoch&&
    s.configurationEpoch===own.configurationEpoch&&s.dimensionEpoch===own.dimensionEpoch&&s.entityRevision===own.entityRevision&&window?.generation===grant.before.generation&&
    opened.windowId===command.windowId && command.stateId===grant.before.stateId && command.cursor===grant.before.cursor &&
    (!grant.before.windowRef || grant.before.windowRef===opened.windowRef) &&
    grant.slot===command.slot&&grant.button===command.button&&grant.quickMove===command.quickMove&&grant.context===context&&grant.lease===lease&&grant.current();
}

/** @type {typeof qualifiesWorkstationClick} */
export const qualifiesMerchantClick=(fence,command,context,lease,window)=>
  window?.window?.layout.type==='minecraft:merchant'&&command.slot>=0&&command.slot<=2&&
  command.button===0&&!command.quickMove&&qualifiesWorkstationClick(fence,command,context,lease,window);

/** @type {typeof qualifiesWorkstationClick} */
export const qualifiesCrafterClick = (fence,command,context,lease,window) =>
  window?.window?.layout.type==='minecraft:crafter_3x3'&&command.slot>=0&&command.slot<9&&
  !command.quickMove&&qualifiesWorkstationClick(fence,command,context,lease,window);

/** @type {typeof qualifiesWorkstationClick} */
export const qualifiesStonecutterClick = (fence,command,context,lease,window) =>
  window?.window?.layout.type==='minecraft:stonecutter'&&command.slot>=0&&command.slot<2&&
  !command.quickMove&&qualifiesWorkstationClick(fence,command,context,lease,window);

/** @typedef {Readonly<{index:number,before:Snapshot,current:()=>boolean}>} CutChoice */
/** @type {WeakMap<object,{context:Context,lease:Lease,choice:CutChoice&{merchant:true,begin:()=>void}}>} */
const offers=new WeakMap();

/** @param {object} proof @param {Context} context @param {Lease} lease */
export function takeTradeChoice(proof,context,lease){
  const issued=offers.get(proof);
  if(!issued||issued.context!==context||issued.lease!==lease)return null;
  offers.delete(proof);
  return issued.choice.current()?issued.choice:null;
}
/** @type {WeakMap<object,{context:Context,lease:Lease,choice:CutChoice,claimed:boolean}>} */const choices=new WeakMap();

/** 只有执行中的切石事务才能签发一次选择，不接受外部指定的菜单编号或按钮。
 * @param {object} proof @param {Context} context @param {Lease} lease */
export function takeCutChoice(proof,context,lease){
  const issued=choices.get(proof);
  if(!issued||issued.claimed||issued.context!==context||issued.lease!==lease)return null;
  issued.claimed=true;
  return issued.choice.current()?issued.choice:null;
}

/** @type {typeof qualifiesWorkstationClick} */
export const qualifiesCraftingClick = (fence, command, context, lease, window) =>
  window?.window?.layout.type === 'minecraft:crafting' && qualifiesWorkstationClick(fence,command,context,lease,window);
/** @type {typeof qualifiesWorkstationClick} */
export const qualifiesFurnaceClick = (fence, command, context, lease, window) =>
  isFurnaceType(window?.window?.layout.type) && command.slot >= 0 && command.slot < 3 &&
  qualifiesWorkstationClick(fence,command,context,lease,window);

/** 只认领由单件丢弃事务创建的围栏。普通点击命令没有切换丢弃模式的字段。
 * @type {WeakMap<object,{context:Context,lease:Lease,before:Snapshot,slot:number,current:()=>boolean}>} */
const issuedDrops=new WeakMap();
/** @param {object} fence @param {import('../contracts/inventory-transaction.js').InventoryClickCommand} command
 * @param {Context} context @param {Lease} lease */
export function boundDropSource(fence,command,context,lease){
  const grant=issuedDrops.get(fence);
  if(!grant)return null;
  const slot=grant.before.slots[grant.slot];
  if(grant.context!==context||grant.lease!==lease||command.windowId!==0||command.button!==0||command.quickMove||
    command.stateId!==grant.before.stateId||grant.slot!==command.slot||grant.slot<9||grant.slot>44||
    command.cursor!==grant.before.cursor||command.cursor.kind!=='empty'||!slot||slot.kind!=='resolved'||!grant.current())
    throw new TypeError('丢弃请求与原库存、槽或控制租约不符。');
  return slot;
}

const storageMenus = new Set(['minecraft:generic_9x1', 'minecraft:generic_9x2', 'minecraft:generic_9x3',
  'minecraft:generic_9x4', 'minecraft:generic_9x5', 'minecraft:generic_9x6', 'minecraft:generic_3x3',
  'minecraft:hopper', 'minecraft:shulker_box']);
const empty = Object.freeze({ stack: null, count: 0 });

/** @param {Snapshot} left @param {Snapshot} right */
export function sameWindow(left, right) {
  return left.scope.sessionRef === right.scope.sessionRef && left.scope.epoch === right.scope.epoch &&
    left.scope.configurationEpoch === right.scope.configurationEpoch && left.scope.dimensionEpoch === right.scope.dimensionEpoch &&
    left.scope.entityRevision === right.scope.entityRevision && left.windowId === right.windowId && left.generation === right.generation;
}

/** @param {Snapshot['layout']} layout */
export function isStorageLayout(layout) {
  return layout.kind==='player'||layout.kind==='horse'||storageMenus.has(layout.type);
}

/** @param {Snapshot} snapshot @param {number} slot */
export function ordinarySlot(snapshot, slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= snapshot.slots.length) return false;
  const { layout } = snapshot;
  if (layout.playerSlotOffset !== null && slot >= layout.playerSlotOffset && slot < layout.playerSlotOffset + 36) return true;
  return storageMenus.has(layout.type) || layout.kind === 'horse' && slot >= 2;
}

/** @param {Snapshot} snapshot @param {number} slot @param {EquipmentAccess} [equipment] */
function usableSlot(snapshot,slot,equipment){
  if(equipment && (snapshot.windowId!==0 || equipment.current()!==true))return false;
  return ordinarySlot(snapshot,slot) || equipment!==undefined && equipment.slot===slot &&
    (slot===45 || slot>=5 && slot<=8);
}
/** @param {import('../contracts/inventory-transaction.js').InventoryStack} stack @param {number} slot @param {EquipmentAccess} [equipment] */
function capacityAt(stack,slot,equipment){return equipment?.armor && equipment.slot===slot ? 1 : slotCapacity(stack);}

/** @param {StackState} value @param {number} count @returns {StackState} */
function counted(value, count) { return count === 0 ? empty : Object.freeze({ stack: value.stack, count }); }

/** 原生Container的普通槽位容量上限为99，再受物品最大堆叠限制。 @param {import('../contracts/inventory-transaction.js').InventoryStack} stack */
function slotCapacity(stack) { return Math.min(99, inventoryMaxStackSize(stack)); }

/** @param {unknown} input */
function transferInput(input) {
  try {return {...readDataRecord(input,['from','to']),count:null};}
  catch {return readDataRecord(input,['from','to','count']);}
}

/** @param {number} from @param {number} to @param {number} count @param {number} amount @param {number} capacity @param {boolean} exact */
function transferPlan(from,to,count,amount,capacity,exact) {
  if(!exact)return [{slot:from,button:/** @type {0|1} */(0)},{slot:to,button:/** @type {0|1} */(0)},...(amount<count?[{slot:from,button:/** @type {0|1} */(0)}]:[])];
  /** @type {{slot:number,button:0|1}[]|null} */let best=null;
  for(const button of /** @type {const} */([0,1])){
    const picked=button===0?count:Math.ceil(count/2);
    if(picked<amount)continue;
    const surplus=picked-amount,first={slot:from,button};
    const candidates=[];
    if(picked===amount||capacity===amount)candidates.push([first,{slot:to,button:/** @type {const} */(0)},...(surplus?[{slot:from,button:/** @type {const} */(0)}]:[])]);
    candidates.push([first,...Array.from({length:surplus},()=>({slot:from,button:/** @type {const} */(1)})),{slot:to,button:/** @type {const} */(0)}]);
    candidates.push([first,...Array.from({length:amount},()=>({slot:to,button:/** @type {const} */(1)})),...(surplus?[{slot:from,button:/** @type {const} */(0)}]:[])]);
    for(const candidate of candidates)if(!best||candidate.length<best.length)best=candidate;
  }
  if(!best)throw new Error('精确转移缺少合法分配计划。');
  return best;
}

/** @param {Snapshot} before @param {number} from @param {number} to */
function swapOrder(before,from,to) {
  const first=inventoryStackState(before.slots[from]),second=inventoryStackState(before.slots[to]);
  return !first.stack||sameInventoryItem(first.stack,second.stack)&&second.count>first.count?{from:to,to:from}:{from,to};
}

/** 普通容器与背包的左右键拾取。工作站结果槽和物品自定义点击另走对应契约。
 * @param {Snapshot} snapshot @param {number} slot @param {0|1} button @param {EquipmentAccess} [equipment] @returns {Prediction} */
export function predictInventoryPickup(snapshot, slot, button, equipment) {
  return predictPickup(snapshot,slot,button,equipment,false);
}
/** @param {Snapshot} snapshot @param {number} slot */
function isProductionInput(snapshot,slot){
  if(snapshot.layout.type==='minecraft:merchant')return currentPayment(snapshot,slot)?.kind==='resolved';
  if(snapshot.layout.type==='minecraft:crafter_3x3'){
    const state=crafterSettings(snapshot);
    return Number.isInteger(slot)&&slot>=0&&slot<9&&state!==null&&!state.powered&&state.enabled[slot];
  }
  return slot===0&&stonecutterWindow(snapshot)||Number.isInteger(slot)&&slot>=1&&slot<=9&&craftingWindow(snapshot);
}
/** @param {Snapshot} snapshot @param {number} slot @param {0|1} button @param {EquipmentAccess|undefined} equipment @param {boolean} grid */
function predictPickup(snapshot,slot,button,equipment,grid){
  if (!usableSlot(snapshot,slot,equipment)&&!(grid&&isProductionInput(snapshot,slot))) throw new TypeError('该槽位需要专用库存操作。');
  if (button !== 0 && button !== 1) throw new TypeError('拾取操作只接受左键或右键。');
  const target = inventoryStackState(snapshot.slots[slot]), cursor = inventoryStackState(snapshot.cursor);
  if(equipment && equipment.slot===slot){
    if(target.stack && equipment.mayTake(target.stack)!==true)throw new TypeError('当前装备不能取下。');
    if(cursor.stack && equipment.mayPlace(cursor.stack)!==true)throw new TypeError('该物品不能放入这个装备槽。');
  }
  if ((target.stack?.id === 'minecraft:bundle' || cursor.stack?.id === 'minecraft:bundle') &&
      !(button === 0 && !target.stack && cursor.stack?.id === 'minecraft:bundle' &&
        ordinarySlot(snapshot, slot) && cursor.count <= slotCapacity(cursor.stack)) &&
      !(grid&&isProductionInput(snapshot,slot)&&button===0&&!cursor.stack&&
        target.stack?.id==='minecraft:bundle'&&target.count<=slotCapacity(target.stack))) {
    throw new TypeError('收纳袋需要专用物品操作。');
  }
  if (!cursor.stack) {
    const picked = button === 0 ? target.count : Math.ceil(target.count / 2);
    return Object.freeze({ slot: counted(target, target.count - picked), cursor: counted(target, picked) });
  }
  if (snapshot.layout.type === 'minecraft:shulker_box' && slot < snapshot.layout.containerSlots && cursor.stack.id.endsWith('shulker_box')) {
    throw new TypeError('潜影盒不能放入潜影盒。');
  }
  if (!target.stack || sameInventoryItem(target.stack, cursor.stack)) {
    const capacity = capacityAt(cursor.stack,slot,equipment) - target.count;
    const placed = Math.max(0, Math.min(cursor.count, capacity, button === 0 ? cursor.count : 1));
    return Object.freeze({ slot: counted(cursor, target.count + placed), cursor: counted(cursor, cursor.count - placed) });
  }
  if (cursor.count > capacityAt(cursor.stack,slot,equipment)) throw new TypeError('光标物品超过该槽位的堆叠上限。');
  return Object.freeze({ slot: cursor, cursor: target });
}

/** 单个窗口同时保留一项点击事务，发送与实际库存变化分别收敛。
 * @param {import('../contracts/inventory-transaction.js').InventoryTransactionPorts & {recovery?:import('../contracts/inventory-transaction.js').InventoryRecoveryPorts}} ports */
export function createInventoryTransactions({ snapshot, validate, sendClick, recovery, validateLayout }) {
  if ([snapshot, validate, sendClick].some(port => typeof port !== 'function')) throw new TypeError('库存事务缺少读取、授权或发送端口。');
  /** @type {PendingClick|null} */ let pending = null;
  /** @type {WeakMap<object,{context:Context,windowRef:string,generation:number}>} */const ownedInputs=new WeakMap();

  /** @param {Snapshot} view @param {Context} context */
  function claimPayments(view,context){
    if(!view.windowRef||!merchantWindow(view))return;
    for(const index of [0,1]){
      const input=currentPayment(view,index);
      if(input?.kind==='resolved')ownedInputs.set(input,{context,windowRef:view.windowRef,generation:view.generation});
    }
  }

  /** 自动收尾只取回原操作已放入的那份槽位。手动关窗仍按当前完整窗口规划归还。
   * @param {Context|CleanupContext} owner */
  function canReturnWindowInputs(owner){
    try{
      const view=snapshot();
      const inputs=view.layout.type==='minecraft:stonecutter'?[currentCutInput(view)]:
        view.layout.type==='minecraft:merchant'?[currentPayment(view,0),currentPayment(view,1)]:[];
      return inputs.every(input=>{
        if(!input)return false;
        if(input.kind==='empty')return true;
        const source=ownedInputs.get(input),original=source?.context;
        return !!source&&!!original&&source.windowRef===view.windowRef&&source.generation===view.generation&&
          original.operationRef===owner.operationRef&&original.sessionRef===owner.sessionRef&&original.epoch===owner.epoch&&
          original.dimensionEpoch===owner.dimensionEpoch&&original.clock===owner.clock&&
          original.sessionRef===view.scope.sessionRef&&original.epoch===view.scope.epoch&&original.dimensionEpoch===view.scope.dimensionEpoch;
      });
    }catch{return false;}
  }
  /** @type {{before:Snapshot,slot:number,sendSequence:number,take?:CraftAccess['take'],instantFurnace?:boolean,previewMayStay?:boolean,quickMove?:true,drop?:true}|null} */ let uncertain = null;
  /** @type {Set<Snapshot>} */ const returning = new Set();
  /** 只读当前窗口的写入状态。查询不能驱动点击确认或解除未决效果。
   * @param {Snapshot} current */
  function hasUnconfirmedClick(current) {
    return !!(pending?.armed && sameWindow(pending.before,current) || uncertain && sameWindow(uncertain.before,current) ||
      [...returning].some(before=>sameWindow(before,current)));
  }
  /** @type {object|null} */ let owner = null;
  let disposed = false;
  /** @type {WeakMap<object,Recovery>} */ const recoveryClaims = new WeakMap();
  /** @type {WeakMap<Context,Recovery>} */ const recoveryOwners = new WeakMap();
  /** @type {Set<()=>void>} */ const recoveryWaiters = new Set();
  function wakeRecovery() { for (const waiter of [...recoveryWaiters]) waiter(); }
  const workstation=createWorkstationRecovery({snapshot,recovery,wait:waitRecovery,returning,
    predict:predictInventoryPickup,prove:clickReceipt});

  /** @param {string} reason @param {Snapshot|null} [before] @param {Prediction|null} [prediction] @returns {Result} */
  function notSent(reason, before = null, prediction = null) {
    return Object.freeze({ status: 'notSent', submission: 'notSent', reason, matchesPrediction: null, prediction, before, after: null, issues: Object.freeze([]), effectRef: null });
  }
  /** @param {PendingClick} entry @param {Omit<Result,'issues'|'effectRef'>} result */
  function finish(entry, result) {
    if (pending !== entry) return;
    pending = null;
    const issues = [];
    try { entry.cancelTimer(); } catch { issues.push('timerReleaseFailed'); }
    try { entry.removeAbort(); } catch { issues.push('abortListenerReleaseFailed'); }
    const proposed=Object.freeze({ ...result, issues: Object.freeze(issues), effectRef: entry.effectRef });
    const final=workstation.finish(entry,proposed)?proposed:Object.freeze({...proposed,status:/** @type {const} */('unknown'),
      matchesPrediction:null,reason:'workstationChanged'});
    if (final.status === 'unknown') uncertain = { before: entry.before, slot: entry.slot, sendSequence: entry.sendSequence, take:entry.take, instantFurnace:entry.instantFurnace,previewMayStay:entry.previewMayStay,quickMove:entry.quickMove,drop:entry.drop };
    if (final.status === 'confirmed') entry.confirmed = final;
    entry.resolve(final); wakeRecovery();
  }
  function reconcile() {
    if (!uncertain) return true;
    try {
      const current = snapshot();
      if (!sameWindow(uncertain.before, current)) uncertain = null;
      else if (current.lastFullSequence !== null && current.lastFullSequence > uncertain.sendSequence ||
          (uncertain.instantFurnace || uncertain.previewMayStay || (current.slots[uncertain.slot]?.source.sequence ?? 0) > uncertain.sendSequence) &&
          ((current.cursor?.source.sequence ?? 0) > uncertain.sendSequence || (uncertain.quickMove||uncertain.drop) && current.cursor===uncertain.before.cursor)) {
        inventoryStackState(current.slots[uncertain.slot]); inventoryStackState(current.cursor);
        if(!uncertain.take||uncertain.take(current,uncertain.sendSequence)!==null)uncertain = null;
      }
    } catch { return false; }
    return uncertain === null;
  }
  /** @param {PendingClick} entry @param {string} reason */
  function interrupt(entry, reason) {
    const submission = entry.submission ?? (entry.armed ? 'unknown' : 'notSent');
    finish(entry, { status: submission === 'notSent' ? 'notSent' : 'unknown', submission, reason,
      matchesPrediction: null, prediction: entry.prediction, before: entry.before, after: entry.latest });
  }
  /** @param {PendingClick} entry @returns {boolean} */
  function check(entry) {
    if (pending !== entry) return false;
    if (disposed) { interrupt(entry, 'disposed'); return false; }
    if (entry.context.signal.aborted) { interrupt(entry, 'cancelled'); return false; }
    if (entry.context.clock.nowMonoMs() >= entry.context.deadlineMonoMs) { interrupt(entry, 'expired'); return false; }
    const validity = validate(entry.context, entry.lease);
    if (!validity.valid) { interrupt(entry, validity.reason); return false; }
    return pending === entry;
  }
  /** 前台与取消后迟到的工作站回包使用相同的槽位、光标和专用结果条件。
   * @param {PendingClick} entry @param {Snapshot} current @returns {Result|null} */
  function clickReceipt(entry,current){
    const submission=entry.submission??entry.sendReceipt?.status;
    if(!entry.armed||!submission||submission==='notSent'||!sameWindow(entry.before,current))return null;
    const slot = current.slots[entry.slot], cursor = current.cursor;
    if(!slot || !cursor || !entry.instantFurnace && !entry.previewMayStay && slot.source.sequence<=entry.sendSequence)return null;
    if(cursor.source.sequence<=entry.sendSequence && !((entry.quickMove||entry.drop)&&cursor===entry.before.cursor))return null;
    const actualSlot=inventoryStackState(slot),actualCursor=inventoryStackState(cursor);
    const matches=entry.take?entry.take(current,entry.sendSequence):
      sameInventoryStackState(actualSlot,entry.prediction.slot)&&sameInventoryStackState(actualCursor,entry.prediction.cursor);
    if(matches===null)return null;
    if(matches&&entry.previewMayStay&&entry.slot===2)claimPayments(current,entry.context);
    if(matches&&entry.slot===0&&stonecutterWindow(entry.before)&&entry.before.slots[0]?.kind==='empty'&&
      entry.before.cursor?.kind==='resolved'&&current.windowRef&&currentCutInput(current)===slot&&slot.kind==='resolved')
      ownedInputs.set(slot,{context:entry.context,windowRef:current.windowRef,generation:current.generation});
    return {status:'confirmed',submission,reason:matches?null:'serverChangedOutcome',matchesPrediction:matches,
      prediction:entry.take?null:entry.prediction,before:entry.before,after:current,issues:[],effectRef:entry.effectRef};
  }
  /** @param {PendingClick} entry @param {Snapshot} current */
  function confirm(entry, current) {
    entry.latest = current;
    if (!sameWindow(entry.before, current)) { interrupt(entry, 'windowChanged'); return; }
    if(entry.submission===null)return;
    try {
      if(!workstation.current(entry,current)){interrupt(entry,'workstationChanged');return;}
      const receipt=clickReceipt(entry,current);
      if(receipt)finish(entry,receipt);
    } catch { interrupt(entry, 'itemStackUnavailable'); }
  }
  function observe() {
    const watched=pending;
    if(watched?.armed&&watched.transition){
      try{watched.transition(snapshot());}catch{interrupt(watched,'workstationChanged');}
    }
    workstation.observe();
    wakeRecovery();
    const entry = pending;
    if (!entry) { const unresolved = uncertain !== null; reconcile(); return unresolved; }
    try { if (check(entry)) confirm(entry, snapshot()); }
    catch { interrupt(entry, 'inventoryUnavailable'); }
    return true;
  }
  /** @param {unknown} input @param {Context} context @param {Lease} lease @param {object} operation @param {Snapshot} [expected] @param {CraftAccess} [crafting] @param {FurnaceAccess} [furnace] @param {DropAccess} [drop] @returns {Promise<Result>} */
  async function performClick(input, context, lease, operation, expected,crafting,furnace,drop) {
    if (disposed) return notSent('disposed');
    if (owner !== operation || pending) return notSent('inventoryBusy');
    if (!reconcile()) return notSent('inventoryEffectUnknown');
    if (context.signal.aborted) return notSent('cancelled');
    if (context.clock.nowMonoMs() >= context.deadlineMonoMs) return notSent('expired');
    const validity = validate(context, lease);
    if (!validity.valid) return notSent(validity.reason);
    const request = readDataRecord(input, ['slot', 'button']);
    const slot = /** @type {number} */ (request.slot), button = /** @type {0|1} */ (request.button);
    const before = snapshot();
    if (before.scope.sessionRef !== context.sessionRef || before.scope.epoch !== context.epoch ||
        before.scope.dimensionEpoch !== context.dimensionEpoch) return notSent('inventoryScopeMismatch');
    if (before.stateId === null || before.lastFullSequence === null) return notSent('inventoryUnavailable', before);
    if (expected && (!sameWindow(before, expected) || before.cursor !== expected.cursor || before.slots[slot] !== expected.slots[slot])) return notSent('windowChanged', before);
    const equipment=recoveryOwners.get(context)?.equipment;
    const configuring=crafting&&!crafting.take&&before.layout.type==='minecraft:crafter_3x3';
    const trading=crafting&&merchantWindow(before)&&button===0&&
      (slot===2?!!crafting.trade&&crafting.take===crafting.trade.take:!crafting.take&&
        (slot>=3||before.cursor?.kind==='empty'&&currentPayment(before,slot)?.kind==='resolved'));
    if(crafting&&(!configuring&&!trading&&!craftingWindow(before)&&!stonecutterWindow(before)||!crafting.current(before)))return notSent('craftingScopeChanged',before);
    if(furnace&&(!furnaceWindow(before)||!furnace.current(before)))return notSent('furnaceScopeChanged',before);
    let prediction;
    try {
      if(drop){
        const reason=checkDrop(drop.plan,before);
        if(reason)return notSent(reason,before);
        if(slot!==drop.plan.from||button!==0||equipment||crafting||furnace)return notSent('invalidSlot',before);
        const source=inventoryStackState(before.slots[slot]);
        prediction={slot:counted(source,source.count-1),cursor:empty};
      }else if(furnace?.predict)prediction=furnace.predict(before);
      else if(crafting?.take){
        const target=trading?2:stonecutterWindow(before)?1:0;
        const output=inventoryStackState(before.slots[target]);
        if(slot!==target||button!==0||!output.stack||before.cursor?.kind!=='empty')return notSent('craftingOutputChanged',before);
        prediction={slot:output,cursor:output};
      }else prediction=predictPickup(before,slot,button,equipment,crafting!==undefined);
    }catch(error){if(!equipment&&!crafting&&!furnace)throw error;return notSent(furnace?'furnaceSlotUnavailable':crafting?'craftingSlotUnavailable':'equipmentChanged',before);}
    if (sameInventoryStackState(inventoryStackState(before.slots[slot]), prediction.slot) &&
        sameInventoryStackState(inventoryStackState(before.cursor), prediction.cursor)) return notSent('noChange', before, prediction);
    /** @type {(result:Result)=>void} */ let resolve = () => {};
    const result = new Promise(/** @param {(result:Result)=>void} done */ done => { resolve = done; });
    const take=crafting?.take??furnace?.receive;
    const transition=crafting?.take&&stonecutterWindow(before)?cutTransition(before):crafting?.trade?.check;
    const entry = /** @type {PendingClick} */ ({ owner: operation, context, lease, before, slot, button, prediction, resolve,transition,
      take:take&&transition?(now,sequence)=>transition(now)&&take(now,sequence):take,
      drop:drop?true:undefined,batch:crafting?.batch,instantFurnace:!!furnace?.receive&&!furnace.quickMove,previewMayStay:!!crafting?.trade,quickMove:furnace?.quickMove,
      armed: false, sendSequence: before.lastSequence, submission: null, latest: null, effectRef: null, sendReceipt: null, confirmed: null, cancelTimer: () => {}, removeAbort: () => {} });
    try{
      if(!workstation.begin(entry,!!crafting||!!furnace))return notSent('workstationRecoveryUnavailable',before,prediction);
    }catch{return notSent('workstationRecoveryUnavailable',before,prediction);}
    recoveryOwners.get(context)?.entries.push(entry);
    pending = entry;
    let previewRejected=false;
    /** @param {Snapshot} state */
    function changedPreview(state){
      if(!crafting||slot<=0||entry.armed||!onlyCraftingPreviewChanged(before,state))return false;
      previewRejected=true;return true;
    }
    const abort = () => interrupt(entry, 'cancelled');
    context.signal.addEventListener('abort', abort, { once: true });
    entry.removeAbort = () => context.signal.removeEventListener('abort', abort);
    try {
      entry.cancelTimer = context.clock.scheduleAt(context.deadlineMonoMs, () => interrupt(entry, 'expired'));
      if (pending !== entry) { entry.cancelTimer(); entry.sendReceipt={status:'notSent'};wakeRecovery();return result; }
      const fence = Object.freeze({ equipment:equipment!==undefined, beforeSend() {
        if (entry.armed || !check(entry)) return false;
        const current = snapshot();
        if (pending !== entry) return false;
        if (!sameWindow(before, current) || current.stateId !== before.stateId ||
            current.slots[slot] !== before.slots[slot] || current.cursor !== before.cursor) {
          if(!changedPreview(current))interrupt(entry, 'inventoryChangedBeforeSend');
          return false;
        }
        if(crafting&&!crafting.current(current)){interrupt(entry,'craftingScopeChanged');return false;}
        if(furnace&&!furnace.current(current)){interrupt(entry,'furnaceScopeChanged');return false;}
        if(!workstation.current(entry,current)){interrupt(entry,'workstationRecoveryUnavailable');return false;}
        if(validateLayout&&!validateLayout(context,current,slot,entry.prediction)){interrupt(entry,'inventoryChangedBeforeSend');return false;}
        if(equipment){
          try {predictInventoryPickup(current,slot,button,equipment);}catch{interrupt(entry,'equipmentChanged');return false;}
        }
        if(drop){
          const reason=checkDrop(drop.plan,current)??drop.onWriting(current);
          if(reason){interrupt(entry,reason);return false;}
        }
        furnace?.onWriting?.(current);
        entry.sendSequence = current.lastSequence;
        entry.armed = true;
        return true;
      } });
      if(drop)issuedDrops.set(fence,{context,lease,before,slot,current:()=>{
        if(disposed||pending!==entry||owner!==operation)return false;
        const state=snapshot();
        return state.stateId===before.stateId&&!checkDrop(drop.plan,state);
      }});
      const access=crafting??furnace;
      if(access && slot<before.layout.containerSlots)issuedWorkstationClicks.set(fence,{before,slot,button,context,lease,quickMove:furnace?.quickMove,current:()=>{
        if(disposed||owner!==operation||pending!==entry)return false;
        const state=snapshot();
        if(state.stateId!==before.stateId){changedPreview(state);return false;}
        return sameWindow(before,state)&&state.cursor===before.cursor&&state.slots[slot]===before.slots[slot]&&access.current(state);
      }});
      const command = Object.freeze({ windowId: before.windowId, stateId: before.stateId, slot, button,
        ...(furnace?.quickMove?{quickMove:/** @type {const} */(true)}:{}),cursor: /** @type {import('../contracts/player-inventory.js').InventorySlot} */ (before.cursor) });
      Promise.resolve(sendClick(command, context, lease, fence)).then(receipt => {
        entry.sendReceipt = receipt; entry.effectRef = receipt.effectRef ?? null; wakeRecovery();
        if (pending !== entry) return;
        if (!['sent', 'notSent', 'unknown'].includes(receipt.status) || receipt.status !== 'notSent' && !entry.armed) {
          interrupt(entry, 'invalidSendReceipt'); return;
        }
        entry.submission = receipt.status;
        entry.effectRef = receipt.effectRef ?? null;
        if (receipt.status === 'notSent') { interrupt(entry,previewRejected?'craftingPreviewChanged':receipt.reason??'sendRejected'); return; }
        if (check(entry)) confirm(entry, snapshot());
      }).catch(() => { entry.sendReceipt = {status:entry.armed?'unknown':'notSent'}; wakeRecovery(); interrupt(entry, 'sendFailed'); });
    } catch { entry.sendReceipt = {status:entry.armed?'unknown':'notSent'}; wakeRecovery(); interrupt(entry, 'sendFailed'); }
    return result;
  }
  /** @param {unknown} input @param {Context} context @param {Lease} lease @param {Snapshot} [expected] */
  async function click(input, context, lease, expected) {
    if (owner) return notSent('inventoryBusy');
    const operation = Object.freeze({}); owner = operation;
    try { return await performClick(input, context, lease, operation, expected); }
    finally { if (owner === operation) owner = null; }
  }
  /** @param {DropAccess} access @param {Context} context @param {Lease} lease */
  async function dropOne(access,context,lease){
    if(owner)return notSent('inventoryBusy');
    const operation=Object.freeze({});owner=operation;
    try{
      return await performClick({slot:access.plan.from,button:0},context,lease,operation,access.plan.before,undefined,undefined,access);
    }finally{if(owner===operation)owner=null;}
  }
  /** @param {import('./crafterTransfer.js').Request} request @param {Context} context @param {Lease} lease
   * @param {import('./crafterTransfer.js').Ports} ports */
  async function crafterGrid(request,context,lease,ports){
    if(disposed||owner||pending||!reconcile())return gridFailure('controlUnavailable');
    const operation=Object.freeze({});owner=operation;
    /** @type {((slot:number|null)=>void)|null} */let watch=null;
    const observeGrid=()=>{
      if(owner===operation)watch?.(pending?.owner===operation&&pending.armed?pending.slot:null);
    };
    recoveryWaiters.add(observeGrid);
    try{
      return await runCrafterGrid(request,context,ports,{snapshot,observe:check=>{watch=check;},
        predict:(before,slot,button)=>predictPickup(before,slot,button,undefined,true),
        click:(slot,button,before,access)=>performClick({slot,button},context,lease,operation,before,access)});
    }finally{recoveryWaiters.delete(observeGrid);if(owner===operation)owner=null;}
  }
  /** @param {import('../contracts/inventory-transaction.js').CraftRequest} request @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-transaction.js').CraftPorts} ports */
  async function craft(request,context,lease,ports){
    return produce(request,context,lease,ports);
  }
  /** @param {import('../contracts/inventory-transaction.js').CraftRequest} request @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-transaction.js').CuttingPorts} ports */
  async function cut(request,context,lease,ports){
    return produce(request,context,lease,ports,ports);
  }
  /** @param {import('../contracts/inventory-transaction.js').CraftRequest} request @param {Context} context @param {Lease} lease
   * @param {import('../contracts/inventory-transaction.js').CraftPorts} ports @param {import('../contracts/inventory-transaction.js').CuttingPorts} [cutting]
   * @returns {Promise<import('../contracts/inventory-transaction.js').CraftResult>} */
  async function produce(request,context,lease,ports,cutting){
    if(disposed||owner||pending||!reconcile())return unavailableCraft(request,'inventoryBusy');
    const operation=Object.freeze({});owner=operation;
    /** @type {((slot:number|null)=>void)|null} */let watch=null;
    const observeGrid=()=>{
      if(owner===operation)watch?.(pending?.owner===operation&&pending.armed?pending.slot:null);
    };
    recoveryWaiters.add(observeGrid);
    /** @type {import('./crafting.js').Steps} */
    const steps={snapshot,click:(slot,button,before,access)=>performClick({slot,button},context,lease,operation,before,access),
      watchGrid:check=>{watch=check;},wait:probe=>waitForCraft(probe,context,lease,operation)};
    try{
      if(!cutting)return await runCrafting(request,context,ports,steps);
      return await runStonecutting(request,context,cutting,{...steps,choose:async(before,index,valid)=>{
        if(!stonecutterWindow(before)||!Number.isInteger(index)||index<0||index>2147483647||
           before.cursor?.kind!=='empty'||before.slots[0]?.kind!=='resolved'||before.slots[1]?.kind!=='empty')
          return {status:'notSent'};
        const proof=Object.freeze({});
        const current=()=>{
          if(!choices.has(proof)||disposed||owner!==operation||pending||context.signal.aborted||
              context.clock.nowMonoMs()>=context.deadlineMonoMs||!validate(context,lease).valid||!cutting.current())return false;
          const now=snapshot();
          return sameWindow(before,now)&&before.windowRef===now.windowRef&&before.stateId===now.stateId&&
            before.lastFullSequence===now.lastFullSequence&&before.cursor===now.cursor&&
            before.slots[0]===now.slots[0]&&before.slots[1]===now.slots[1]&&valid(now);
        };
        choices.set(proof,{context,lease,claimed:false,choice:Object.freeze({index,before,current})});
        try{return await cutting.sendChoice(proof,context,lease);}
        catch{return {status:'unknown'};}
        finally{choices.delete(proof);}
      }});
    }
    catch{return unavailableCraft(request,'craftingUnavailable');}
    finally{recoveryWaiters.delete(observeGrid);if(owner===operation)owner=null;}
  }
  /** @param {import('../contracts/inventory-transaction.js').FurnaceLoadRequest|import('../contracts/inventory-transaction.js').FurnaceCollectRequest} request
   * @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-transaction.js').FurnacePorts} ports */
  async function furnaceTransfer(request,context,lease,ports){
    if(disposed||owner||pending||!reconcile())return unavailableFurnace(request,'inventoryBusy');
    const operation=Object.freeze({});
    owner=operation;
    try {return await runFurnaceTransfer(request,context,ports,{snapshot,transferPlan,
      click:(slot,button,before,access)=>performClick({slot,button},context,lease,operation,before,undefined,access)});}
    finally {if(owner===operation)owner=null;}
  }
  /** @param {import('../contracts/inventory-transaction.js').FurnaceLoadRequest} request @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-transaction.js').FurnacePorts} ports */
  const furnaceLoad=(request,context,lease,ports)=>furnaceTransfer(request,context,lease,ports);
  /** @param {import('../contracts/inventory-transaction.js').FurnaceCollectRequest} request @param {Context} context @param {Lease} lease @param {import('../contracts/inventory-transaction.js').FurnacePorts} ports */
  const furnaceCollect=(request,context,lease,ports)=>furnaceTransfer(request,context,lease,ports);
  /** @param {import('../contracts/merchant.js').Trade} request @param {import('../contracts/entity-care.js').EntityData} data
   * @param {Context} context @param {Lease} lease @param {import('./merchantTrade.js').TradePorts} ports */
  async function trade(request,data,context,lease,ports){
    if(disposed||owner||pending||!reconcile())return 'busy';
    const operation=Object.freeze({});
    owner=operation;
    /** @type {(()=>void)|null} */let watcher=null;
    const observeOffer=()=>{if(owner===operation)watcher?.();};
    recoveryWaiters.add(observeOffer);
    try{
      return await runTrade(request,data,ports,{snapshot,
        click:(before,slot,access)=>performClick({slot,button:0},context,lease,operation,before,access),
        wait:test=>waitForCraft(test,context,lease,operation),watch:read=>{watcher=read;},
        claim:view=>claimPayments(view,context),
        choose:async(before,index,begin)=>{
          if(!merchantWindow(before)||!Number.isInteger(index)||index<0||index>255||index!==request.quote.offer.index||
            before.cursor?.kind!=='empty'||before.slots[2]?.kind!=='empty')return {status:'notSent'};
          const proof=Object.freeze({});
          const current=()=>{
            if(disposed||owner!==operation||pending||context.signal.aborted||
              context.clock.nowMonoMs()>=context.deadlineMonoMs||!validate(context,lease).valid||!ports.current())return false;
            const now=snapshot();
            return sameMerchantWindow(before,now)&&before.stateId===now.stateId&&before.lastFullSequence===now.lastFullSequence&&
              before.cursor===now.cursor&&before.slots.every((slot,i)=>slot===now.slots[i]);
          };
          offers.set(proof,{context,lease,choice:Object.freeze({merchant:true,index,before,current,begin})});
          try{return await ports.sendChoice(proof,context,lease);}
          catch{return {status:'unknown'};}
          finally{offers.delete(proof);}
        }
      });
    }finally{recoveryWaiters.delete(observeOffer);if(owner===operation)owner=null;}
  }

  /** @param {()=>boolean} probe @param {Context} context @param {Lease} lease @param {object} operation */
  function waitForCraft(probe,context,lease,operation){
    return new Promise(/** @param {(ready:boolean)=>void} resolve */(resolve,reject)=>{
      let cancel=()=>{};
      const done=(/** @type {boolean} */ok)=>{cancel();recoveryWaiters.delete(check);context.signal.removeEventListener('abort',check);resolve(ok);};
      function check(){
        try{if(disposed||owner!==operation||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||!validate(context,lease).valid)done(false);
          else if(probe())done(true);}
        catch(error){cancel();recoveryWaiters.delete(check);context.signal.removeEventListener('abort',check);reject(error);}
      }
      recoveryWaiters.add(check);context.signal.addEventListener('abort',check,{once:true});cancel=context.clock.scheduleAt(context.deadlineMonoMs,()=>done(false));check();
    });
  }
  /** @param {number} slot @param {Context} context @param {Lease} lease @param {Snapshot} before @param {()=>boolean} current */
  async function takeCraftingInput(slot,context,lease,before,current){
    if(owner||!isProductionInput(before,slot)||before.cursor?.kind!=='empty'||!current())return notSent('craftingInputUnavailable');
    const operation=Object.freeze({});owner=operation;
    try{return await performClick({slot,button:0},context,lease,operation,before,{current:state=>current()&&sameWindow(before,state)&&state.cursor?.kind==='empty'});}
    finally{if(owner===operation)owner=null;}
  }
  /** 整栈转移先拾取、再放入，目标剩余容量不足时把光标余量放回来源。
   * @param {unknown} input @param {Context} context @param {Lease} lease
   * @returns {Promise<import('../contracts/inventory-transaction.js').InventoryMoveResult>} */
  async function moveStack(input, context, lease, split=false) {
    /** @type {Result[]} */ const clicks = [];
    let requested = 0, moved = 0;
    /** @param {'completed'|'partial'|'notSent'|'unknown'} status @param {string|null} reason */
    const result = (status, reason) => Object.freeze({ status, moved, requested, reason, clicks: Object.freeze([...clicks]) });
    if (owner) return result('notSent', 'inventoryBusy');
    const operation = Object.freeze({}); owner = operation;
    try {
      const request = transferInput(input);
      const from = /** @type {number} */ (request.from), to = /** @type {number} */ (request.to), before = snapshot();
      const recoveryOwner = recoveryOwners.get(context);
      if (recoveryOwner && (recoveryOwner.from !== from || recoveryOwner.to !== to || recoveryOwner.closed || !sameWindow(recoveryOwner.before,before))) return result('notSent','invalidRecoveryClaim');
      const equipment=recoveryOwner?.equipment;
      if (!usableSlot(before,from,equipment) || !usableSlot(before,to,equipment) || from === to) return result('notSent', 'invalidTransferSlots');
      const source = inventoryStackState(before.slots[from]), target = inventoryStackState(before.slots[to]);
      const exact=request.count!==null;
      requested = exact?/** @type {number} */(request.count):source.count;
      if(exact&&(!Number.isInteger(requested)||requested<1||requested>99))return result('notSent','invalidTransferCount');
      if(split&&(!exact||requested>=source.count))return result('notSent','splitRequiresRemainder');
      if (inventoryStackState(before.cursor).count) return result('notSent', 'cursorOccupied');
      if (!source.stack) return result('notSent', 'sourceEmpty');
      if(exact&&requested>source.count)return result('notSent','sourceInsufficient');
      if(source.count>slotCapacity(source.stack))return result('notSent','sourceStackTooLarge');
      if (target.stack && !sameInventoryItem(source.stack, target.stack)) return result('notSent', 'incompatibleTarget');
      const capacity = capacityAt(source.stack,to,equipment) - target.count;
      if (capacity <= 0) return result('notSent', 'targetFull');
      if(exact&&capacity<requested)return result('notSent','targetCapacityInsufficient');
      predictInventoryPickup(before,from,0,equipment);
      predictInventoryPickup(Object.freeze({ ...before, cursor: before.slots[from] }),to,0,equipment);
      let expectedSource=source,expectedTarget=target;
      /** @type {StackState} */let expectedCursor=empty;
      /** 只归还最后一次已确认的余量，来源槽和光标必须仍与该步相符。 */
      async function restoreCursor() {
        const current = snapshot();
        if (!sameWindow(before, current)) return false;
        const carried = inventoryStackState(current.cursor), original = inventoryStackState(current.slots[from]);
        if (!carried.count) return true;
        if (!sameInventoryStackState(carried,expectedCursor)||!sameInventoryStackState(original,expectedSource)||
            !sameInventoryItem(carried.stack, source.stack) || original.stack && !sameInventoryItem(original.stack, carried.stack) ||
            !carried.stack || original.count + carried.count > capacityAt(carried.stack,from,equipment)) return false;
        const restored = await performClick({ slot: from, button: 0 }, context, lease, operation);
        clicks.push(restored);
        return restored.status === 'confirmed' && restored.matchesPrediction;
      }
      const amount=Math.min(requested,capacity),plan=transferPlan(from,to,source.count,amount,capacity,exact);
      for(const action of plan){
        const current=snapshot();
        if(!sameWindow(before,current))return result(clicks.length?'partial':'notSent','windowChanged');
        const currentSource=inventoryStackState(current.slots[from]),currentTarget=inventoryStackState(current.slots[to]),currentCursor=inventoryStackState(current.cursor);
        const targetChanged=!sameInventoryStackState(currentTarget,expectedTarget);
        if(targetChanged||!sameInventoryStackState(currentSource,expectedSource)||!sameInventoryStackState(currentCursor,expectedCursor)){
          const restored=clicks.length?await restoreCursor():true;
          return result(clicks.length?'partial':'notSent',restored?(targetChanged?'targetChanged':'inventoryChanged'):'cursorNotRestored');
        }
        const next=await performClick(action,context,lease,operation);clicks.push(next);
        if(next.status==='unknown')return result('unknown',next.reason);
        if(next.status==='notSent'){
          if(clicks.length===1)return result('notSent',next.reason);
          const restored=await restoreCursor();return result('partial',restored?next.reason:'cursorNotRestored');
        }
        if(!next.matchesPrediction||!next.prediction)return result('unknown','serverChangedOutcome');
        expectedCursor=next.prediction.cursor;
        if(action.slot===from)expectedSource=next.prediction.slot;
        else {expectedTarget=next.prediction.slot;moved=expectedTarget.count-target.count;}
      }
      return result(moved === requested ? 'completed' : 'partial', moved === requested ? null : 'targetCapacity');
    } finally { if (owner === operation) owner = null; }
  }
  /** @param {unknown} input @param {Context} context @param {Lease} lease */
  function splitStack(input,context,lease){return moveStack(input,context,lease,true);}
  /** @param {unknown} input @param {Context} context @param {Lease} lease
   * @returns {Promise<import('../contracts/inventory-transaction.js').InventorySwapResult>} */
  async function swapStacks(input,context,lease) {
    /** @type {Result[]} */const clicks=[];
    let fromCount=0,toCount=0,confirmedSteps=0;
    /** @type {Snapshot|null} */let before=null;
    let from=-1,to=-1;
    /** @param {'completed'|'partial'|'notSent'|'unknown'} status @param {string|null} reason @returns {import('../contracts/inventory-transaction.js').InventorySwapResult} */
    const result=(status,reason)=>{
      let swapped=/** @type {boolean|null} */(status==='unknown'?null:false);
      if(before&&status!=='unknown'){
        const confirmed=clicks.filter(click=>click.status==='confirmed'&&click.matchesPrediction).at(-1)?.after;
        const observed=confirmed??(clicks.length===0?before:null);
        swapped=observed&&sameWindow(before,observed)?sameInventoryStackState(inventoryStackState(observed.slots[from]),inventoryStackState(before.slots[to]))&&
          sameInventoryStackState(inventoryStackState(observed.slots[to]),inventoryStackState(before.slots[from]))&&inventoryStackState(observed.cursor).count===0:false;
      }
      return Object.freeze({status,reason,fromCount,toCount,swapped,confirmedSteps,clicks:Object.freeze([...clicks])});
    };
    if(owner)return result('notSent','inventoryBusy');
    const inputFields=readDataRecord(input,['from','to']);from=/** @type {number} */(inputFields.from);to=/** @type {number} */(inputFields.to);
    before=snapshot();
    const equipment=recoveryOwners.get(context)?.equipment;
    if(!usableSlot(before,from,equipment)||!usableSlot(before,to,equipment)||from===to){before=null;return result('notSent','invalidTransferSlots');}
    const first=inventoryStackState(before.slots[from]),second=inventoryStackState(before.slots[to]);fromCount=first.count;toCount=second.count;
    if(inventoryStackState(before.cursor).count)return result('notSent','cursorOccupied');
    if(first.stack&&first.count>slotCapacity(first.stack)||second.stack&&second.count>slotCapacity(second.stack))return result('notSent','sourceStackTooLarge');
    const order=swapOrder(before,from,to),prepared=recoveryOwners.get(context);
    if(prepared&&(prepared.kind!=='swap'||prepared.logicalFrom!==from||prepared.logicalTo!==to||!sameWindow(prepared.before,before)))return result('notSent','invalidRecoveryClaim');
    if(sameInventoryStackState(first,second))return result('completed',null);
    if(!first.stack||!second.stack||sameInventoryItem(first.stack,second.stack)){
      const moved=await moveStack({...order,count:Math.abs(first.count-second.count)},context,lease);
      clicks.push(...moved.clicks);confirmedSteps=clicks.filter(click=>click.status==='confirmed').length;
      return result(moved.status,moved.reason);
    }
    const operation=Object.freeze({});owner=operation;
    try {
      let expectedFirst=first,expectedSecond=second;
      /** @type {StackState} */let expectedCursor=empty;
      for(const slot of [from,to,from]){
        const current=snapshot();
        if(!sameWindow(before,current)||!sameInventoryStackState(inventoryStackState(current.slots[from]),expectedFirst)||
          !sameInventoryStackState(inventoryStackState(current.slots[to]),expectedSecond)||!sameInventoryStackState(inventoryStackState(current.cursor),expectedCursor))return result(confirmedSteps?'partial':'notSent','inventoryChanged');
        const clicked=await performClick({slot,button:0},context,lease,operation);clicks.push(clicked);
        if(clicked.status==='unknown')return result('unknown',clicked.reason);
        if(clicked.status==='notSent')return result(confirmedSteps?'partial':'notSent',clicked.reason);
        confirmedSteps++;
        if(!clicked.matchesPrediction||!clicked.prediction)return result('unknown','serverChangedOutcome');
        if(slot===from)expectedFirst=clicked.prediction.slot;else expectedSecond=clicked.prediction.slot;
        expectedCursor=clicked.prediction.cursor;
      }
      return result('completed',null);
    } finally {if(owner===operation)owner=null;}
  }
  /** @param {unknown} input @param {Context} context @param {Lease} lease
   * @param {EquipmentAccess} [equipment] @returns {import('../contracts/inventory-transaction.js').InventoryRecoveryPreparation} */
  function prepareRecovery(input,context,lease,equipment) {
    /** @param {string} reason @param {number} [requested] */
    const rejected=(reason,requested=0)=>Object.freeze({status:/** @type {const} */('notSent'),result:Object.freeze({status:/** @type {const} */('notSent'),reason,requested,moved:0,clicks:Object.freeze([])})});
    if (!recovery) return rejected('recoveryUnavailable');
    if(equipment&&(!context.authorizationScope.permissions.includes('equipment')||!lease.resources.includes('equipment')))return rejected('equipmentControlUnavailable');
    if (disposed) return rejected('disposed');
    if (recoveryOwners.has(context)) return rejected('inventoryBusy');
    const validity=validate(context,lease);if(!validity.valid)return rejected(validity.reason);
    const request = transferInput(input), before = snapshot();
    const from = /** @type {number} */(request.from), to = /** @type {number} */(request.to);
    if (!usableSlot(before,from,equipment) || !usableSlot(before,to,equipment) || from===to) return rejected('invalidTransferSlots');
    if(before.stateId===null||before.lastFullSequence===null)return rejected('inventoryUnavailable');
    const source=before.slots[from],target=before.slots[to],cursor=before.cursor;
    if(!source||!target||!cursor||[source,target,cursor].some(slot=>slot.kind==='unresolved'))return rejected('itemStackUnavailable');
    const sourceState=inventoryStackState(source),targetState=inventoryStackState(target);
    const exact=request.count!==null,requested=exact?/** @type {number} */(request.count):sourceState.count;
    if(exact&&(!Number.isInteger(requested)||requested<1||requested>99))return rejected('invalidTransferCount');
    if(inventoryStackState(cursor).count)return rejected('cursorOccupied',requested);
    if(!sourceState.stack)return rejected('sourceEmpty',requested);
    if(exact&&requested>sourceState.count)return rejected('sourceInsufficient',requested);
    if(sourceState.count>slotCapacity(sourceState.stack))return rejected('sourceStackTooLarge',requested);
    if(targetState.stack&&!sameInventoryItem(sourceState.stack,targetState.stack))return rejected('incompatibleTarget',requested);
    if(targetState.count>=capacityAt(sourceState.stack,to,equipment))return rejected('targetFull',requested);
    if(exact&&requested>capacityAt(sourceState.stack,to,equipment)-targetState.count)return rejected('targetCapacityInsufficient',requested);
    try {predictInventoryPickup(before,from,0,equipment);predictInventoryPickup({...before,cursor:source},to,0,equipment);}
    catch {return rejected('specialInventoryOperationRequired',requested);}
    const claim = recovery.prepare(from,context,lease,equipment);
    const record = {claim,context,lease,before,from,to,kind:/** @type {const} */('transfer'),equipment,logicalFrom:from,logicalTo:to,requested,entries:[],result:null,closed:false};
    recoveryClaims.set(claim,record);recoveryOwners.set(context,record);return Object.freeze({status:'prepared',claim});
  }
  /** @param {unknown} input @param {Context} context @param {Lease} lease
   * @param {EquipmentAccess} [equipment] @returns {import('../contracts/inventory-transaction.js').InventorySwapRecoveryPreparation} */
  function prepareSwapRecovery(input,context,lease,equipment) {
    let fromCount=0,toCount=0;
    /** @param {string} reason */const rejected=reason=>Object.freeze({status:/** @type {const} */('notSent'),result:Object.freeze({status:/** @type {const} */('notSent'),reason,fromCount,toCount,swapped:false,confirmedSteps:0,clicks:Object.freeze([])})});
    if(!recovery?.prepareSwap)return rejected('recoveryUnavailable');
    if(equipment&&(!context.authorizationScope.permissions.includes('equipment')||!lease.resources.includes('equipment')))return rejected('equipmentControlUnavailable');
    if(disposed)return rejected('disposed');if(recoveryOwners.has(context))return rejected('inventoryBusy');
    const validity=validate(context,lease);if(!validity.valid)return rejected(validity.reason);
    const data=readDataRecord(input,['from','to']),from=/** @type {number} */(data.from),to=/** @type {number} */(data.to),before=snapshot();
    if(!usableSlot(before,from,equipment)||!usableSlot(before,to,equipment)||from===to)return rejected('invalidTransferSlots');
    if(before.stateId===null||before.lastFullSequence===null)return rejected('inventoryUnavailable');
    const first=before.slots[from],second=before.slots[to],cursor=before.cursor;
    if(!first||!second||!cursor||[first,second,cursor].some(slot=>slot.kind==='unresolved'))return rejected('itemStackUnavailable');
    const a=inventoryStackState(first),b=inventoryStackState(second);fromCount=a.count;toCount=b.count;
    if(inventoryStackState(cursor).count)return rejected('cursorOccupied');
    if(a.stack&&a.count>slotCapacity(a.stack)||b.stack&&b.count>slotCapacity(b.stack))return rejected('sourceStackTooLarge');
    try {predictInventoryPickup({...before,cursor:first},to,0,equipment);predictInventoryPickup({...before,cursor:second},from,0,equipment);}
    catch {return rejected('specialInventoryOperationRequired');}
    const order=swapOrder(before,from,to),claim=recovery.prepareSwap(order.from,order.to,context,lease,equipment);
    const record={claim,context,lease,before,from:order.from,to:order.to,kind:/** @type {const} */('swap'),equipment,logicalFrom:from,logicalTo:to,requested:0,entries:[],result:null,closed:false};
    recoveryClaims.set(claim,record);recoveryOwners.set(context,record);return Object.freeze({status:'prepared',claim});
  }
  /** @param {Recovery} record @param {Result} [returned] @returns {import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} */
  function recoveryProgress(record,returned) {
    try {
      const sent=record.entries.filter(entry=>entry.sendReceipt?.status!=='notSent');
      if(sent.some(entry=>!entry.confirmed?.matchesPrediction))return null;
      if(record.kind==='swap'){
        const observed=returned?.after??sent.at(-1)?.confirmed?.after??record.before;
        if(!sameWindow(record.before,observed)||inventoryStackState(observed.cursor).count)return null;
        return Object.freeze({kind:'swap',fromCount:inventoryStackState(record.before.slots[record.logicalFrom]).count,
          toCount:inventoryStackState(record.before.slots[record.logicalTo]).count,swapped:sameInventoryStackState(inventoryStackState(observed.slots[record.logicalFrom]),inventoryStackState(record.before.slots[record.logicalTo]))&&
          sameInventoryStackState(inventoryStackState(observed.slots[record.logicalTo]),inventoryStackState(record.before.slots[record.logicalFrom]))});
      }
      let moved=0;
      for(const entry of sent){
        if(entry.slot!==record.to)continue;
        const confirmed=entry.confirmed;
        if(!confirmed?.prediction||!confirmed.before)return null;
        const change=confirmed.prediction.slot.count-inventoryStackState(confirmed.before.slots[record.to]).count;
        if(change<0)return null;
        moved+=change;
      }
      if(moved>record.requested)return null;
      return Object.freeze({kind:'transfer',requested:record.requested,moved,remaining:record.requested-moved});
    } catch {return null;}
  }
  /** 已确认且空光标的子动作可结束自身claim，不取消父动作。
   * @param {object} claim @param {Context} context @returns {import('../contracts/inventory-transaction.js').InventoryRecoveryFinish} */
  function finishRecovery(claim,context) {
    const record=recoveryClaims.get(claim);
    const pendingResult=()=>Object.freeze({status:/** @type {const} */('pending'),reason:'inventoryRecoveryPending',restored:/** @type {const} */(false),clicks:Object.freeze([])});
    if(!record||record.context!==context||record.closed||!recovery||!validate(context,record.lease).valid)return pendingResult();
    const current=snapshot();
    if(!sameWindow(record.before,current)||!current.cursor||current.cursor.kind!=='empty'||
      record.entries.some(entry=>!entry.sendReceipt||entry.sendReceipt.status!=='notSent'&&!entry.confirmed))return pendingResult();
    const result=Object.freeze({status:/** @type {const} */('settled'),reason:null,restored:false,clicks:Object.freeze(record.entries.flatMap(entry=>entry.confirmed?[entry.confirmed]:[])),progress:recoveryProgress(record)});
    record.closed=true;record.result=Promise.resolve(result);recoveryOwners.delete(context);recovery.release(record.claim,true);
    return result;
  }
  /** @template T @param {Pick<Recovery,'claim'|'context'>} record @param {CleanupContext} cleanup @param {()=>T|null} read @returns {Promise<T>} */
  function waitRecovery(record,cleanup,read,requireScope=true) {
    return new Promise((resolve,reject)=>{
      let complete=false,cancelTimer=()=>{};
      function finish(/** @type {T|null} */ value,/** @type {unknown} */ error) {
        if(complete)return;complete=true;cancelTimer();recoveryWaiters.delete(check);cleanup.signal.removeEventListener('abort',abort);
        if(error)reject(error);else resolve(/** @type {T} */(value));
      }
      function check() {
        try {
          if(cleanup.signal.aborted||cleanup.operationRef!==record.context.operationRef||cleanup.clock.nowMonoMs()>=cleanup.cleanupDeadlineMonoMs||
            requireScope&&(disposed||!recovery?.validate(record.claim,cleanup).valid)) throw new Error('库存恢复资格已失效。');
          const value=read();if(value!==null)finish(value,null);
        } catch(error){finish(null,error);}
      }
      const abort=()=>finish(null,new Error('库存恢复已取消。'));
      recoveryWaiters.add(check);cleanup.signal.addEventListener('abort',abort,{once:true});
      cancelTimer=cleanup.clock.scheduleAt(cleanup.cleanupDeadlineMonoMs,()=>finish(null,new Error('库存恢复超过期限。')));
      check();
    });
  }
  /** @param {Snapshot} current @param {PendingClick} entry */
  function confirmedEntry(current,entry) {
    if(!sameWindow(entry.before,current))throw new Error('库存窗口已改变。');
    const slot=current.slots[entry.slot],cursor=current.cursor;
    if(!slot||!cursor||slot.source.sequence<=entry.sendSequence||cursor.source.sequence<=entry.sendSequence)return null;
    if(!sameInventoryStackState(inventoryStackState(slot),entry.prediction.slot)||!sameInventoryStackState(inventoryStackState(cursor),entry.prediction.cursor))throw new Error('库存结果与本次操作不同。');
    return Object.freeze({status:/** @type {const} */('confirmed'),submission:entry.sendReceipt?.status==='sent'?/** @type {const} */('sent'):/** @type {const} */('unknown'),
      reason:null,matchesPrediction:true,prediction:entry.prediction,before:entry.before,after:current,issues:Object.freeze([]),effectRef:entry.effectRef});
  }
  /** @param {Recovery} record @param {CleanupContext} cleanup @returns {Promise<RecoveryResult>} */
  async function runRecovery(record,cleanup) {
    /** @type {Result[]} */const clicks=[];
    let settled=false,restored=false;
    /** @type {Snapshot|null} */let restoring=null;
    try {
      if(!record.entries.every(entry=>entry.sendReceipt!==null))await waitRecovery(record,cleanup,()=>record.entries.every(entry=>entry.sendReceipt!==null)?true:null,false);
      for(const entry of record.entries)if(entry.confirmed)clicks.push(entry.confirmed);
      const sent=record.entries.filter(entry=>entry.sendReceipt?.status!=='notSent'),last=sent.at(-1);
      if(!last){settled=true;return Object.freeze({status:'settled',reason:null,restored:false,clicks:Object.freeze(clicks),progress:recoveryProgress(record)});}
      if(last){
        const confirmed=last.confirmed??await waitRecovery(record,cleanup,()=>confirmedEntry(snapshot(),last));
        if(!last.confirmed){last.confirmed=confirmed;clicks.push(confirmed);}
      }
      const before=snapshot();if(!sameWindow(record.before,before))throw new Error('库存窗口已改变。');
      if(!inventoryStackState(before.cursor).count){settled=true;return Object.freeze({status:'settled',reason:null,restored:false,clicks:Object.freeze(clicks),progress:recoveryProgress(record)});}
      const source=sent.filter(entry=>entry.slot===record.from).at(-1)?.confirmed;
      if(!last.confirmed?.matchesPrediction||!source?.matchesPrediction||!source.prediction||
        !sameInventoryStackState(inventoryStackState(before.slots[record.from]),source.prediction.slot)||
        !sameInventoryStackState(inventoryStackState(before.cursor),last.confirmed.prediction?.cursor??empty))throw new Error('原槽或光标已不属于已确认操作。');
      const prediction=predictInventoryPickup(before,record.from,0,ordinarySlot(before,record.from)?undefined:record.equipment);
      if(prediction.cursor.count!==0)throw new Error('原槽无法完整接收本次光标。');
      const receipt=await /** @type {import('../contracts/inventory-transaction.js').InventoryRecoveryPorts} */(recovery).send(record.claim,cleanup,{beforeSend:()=>{
        const current=snapshot();
        if(!sameWindow(before,current)||current.stateId!==before.stateId||current.cursor!==before.cursor||current.slots[record.from]!==before.slots[record.from])return false;
        restoring=before;
        returning.add(before);
        return true;
      }});
      if(receipt.status==='notSent')throw new Error('库存归还未发送。');
      const returned=await waitRecovery(record,cleanup,()=>{
        const current=snapshot();if(!sameWindow(before,current))throw new Error('库存归还窗口已改变。');
        const slot=current.slots[record.from],cursor=current.cursor;
        if(!slot||!cursor||slot.source.sequence<=before.lastSequence||cursor.source.sequence<=before.lastSequence)return null;
        if(!sameInventoryStackState(inventoryStackState(slot),prediction.slot)||!sameInventoryStackState(inventoryStackState(cursor),prediction.cursor))throw new Error('库存归还结果不一致。');
        return Object.freeze({status:/** @type {const} */('confirmed'),submission:receipt.status,reason:null,matchesPrediction:true,prediction,before,after:current,issues:Object.freeze([]),effectRef:receipt.effectRef??null});
      });
      clicks.push(returned);settled=true;restored=true;uncertain=null;
      return Object.freeze({status:'settled',reason:null,restored,clicks:Object.freeze(clicks),progress:recoveryProgress(record,returned)});
    } catch {
      return Object.freeze({status:'failed',reason:'inventoryRecoveryIncomplete',restored,clicks:Object.freeze(clicks)});
    } finally {
      if(restoring)returning.delete(restoring);
      record.closed=true;recoveryOwners.delete(record.context);recovery?.release(record.claim,settled);
    }
  }
  /** @param {object} claim @param {CleanupContext} cleanup @returns {Promise<RecoveryResult>} */
  function recover(claim,cleanup) {
    const record=recoveryClaims.get(claim);
    if(!record||!recovery)return Promise.resolve(Object.freeze({status:'failed',reason:'unissuedInventoryRecovery',restored:false,clicks:Object.freeze([])}));
    if(!record.result)record.result=runRecovery(record,cleanup);return record.result;
  }
  /** @param {string} reason */
  function invalidate(reason) { if (pending) interrupt(pending, reason);wakeRecovery(); }
  function dispose() { if (disposed) return false; disposed = true; invalidate('disposed'); return true; }
  return Object.freeze({ hasUnconfirmedClick, readyToClose: () => !disposed && !owner && !pending && reconcile(), click, dropOne, craft, cut, crafterGrid, furnaceLoad, furnaceCollect, takeCraftingInput,
    trade,canReturnWindowInputs,hasWorkstationRecovery:workstation.has,cleanupWorkstation:workstation.cleanupWorkstation,
    workstationProgress:workstation.read,workstationConfirmed:workstation.confirmed,
    moveStack, splitStack, swapStacks, prepareRecovery, prepareSwapRecovery, finishRecovery, recover, observe, invalidate, dispose });
}

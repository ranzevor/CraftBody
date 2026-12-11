import { types } from 'node:util';
import { hasEmptyCraftingInputs } from '../inventory/windowClosing.js';
import { readDataRecord } from '../contracts/data-record.js';
import { createSendGuard } from '../sessions/sendGuard.js';
import { requireInventorySlotSource } from '../adapters/minecraft/networkItemSources.js';
import { networkItemWriteReference } from '../adapters/minecraft/networkItemStack.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState, inventoryMaxStackSize } from '../inventory/inventoryItem.js';
import { isFurnaceType } from '../inventory/furnace.js';
import { predictInventoryPickup, qualifiesCraftingClick, qualifiesFurnaceClick } from '../inventory/inventoryTransactions.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} Validity */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickCommand} Command */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickFence} Fence */
/** @typedef {import('../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} InventorySnapshot */
/** @typedef {{snapshot:()=>InventorySnapshot,validateCleanup:(cleanup:CleanupContext)=>Validity,reserveLease:(lease:Lease,context:Context)=>object,validateLease:(reservation:object,cleanup:CleanupContext)=>Validity,releaseLease:(reservation:object,settled:boolean)=>unknown}} RecoveryPorts */
/** @typedef {import('../contracts/inventory-transaction.js').EquipmentAccess} EquipmentAccess */
/** @typedef {{context:Context,lease:Lease,reservation:object,before:InventorySnapshot,from:number,to:number|null,equipment?:EquipmentAccess,state:'prepared'|'sending'|'closed'}} ReturnClaim */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('../adapters/minecraft/minecraftConnectionDriver.js').createMinecraftConnectionDriver>['createConnection']>['gamePort']>} GamePort */
/** @typedef {{token:object,context:Context,lease:Lease,command:Command,fence:Fence,packet:Readonly<{name:string,params:Record<string,any>}>,attempted:boolean,submitted:boolean,uncertainRegistered:boolean,done:boolean,effectRef:object|null,reason:string|null,returning?:{claim:object,cleanup:CleanupContext}}} ClickBinding */

/** @typedef {Pick<ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>['inventoryPort'],'window'|'closeWindow'>} WindowAccess */
/** @typedef {{token:object,context:Context,lease:Lease,access:WindowAccess,reference:string,windowId:number,attempted:boolean,sent:boolean,closed:boolean}} ClosingWindow */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelectionPort} SelectionPort */
/** @typedef {{token:object,context:Context,lease:Lease,index:number,selection:SelectionPort,before:Selection,committed:Selection|null,attempted:boolean,sent:boolean,done:boolean}} HotbarBinding */

/** @param {unknown} value @returns {object} */
function effectReference(value) {
  if (types.isPromise(value)) void value.catch(() => {});
  if (!value || typeof value !== 'object' || types.isProxy(value) || types.isPromise(value) || !Object.isFrozen(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.hasOwn(value, 'then')) {
    throw new TypeError('库存效果登记需要同步返回不可变引用。');
  }
  return value;
}

/** 将固定库存点击绑定到当前连接、动作上下文及最终发送资格。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,sessionRef:string,
 * validateContext:(context:Context)=>Validity,validateLease:(lease:object,context:Context,resources:readonly string[])=>Validity,
 * getGamePort:()=>GamePort|null,getWindowAccess?:()=>WindowAccess|null,getHotbarSelection?:()=>SelectionPort|null,onSubmitted:(intent:Intent,context:Context,command:Command)=>object,
 * onUncertain:(intent:Intent,context:Context,command:Command,previousEffectRef:object|null)=>object,onHotbarUncertain?:(intent:Intent,context:Context)=>void,blockInteraction?:Pick<ReturnType<typeof import('./blockInteractionTransport.js').createBlockInteractionTransport>,'valid'|'encode'|'write'|'submitted'>,blockWork?:ReturnType<typeof import('./blockWorkTransport.js').createBlockWorkTransport>,recovery?:RecoveryPorts}} options */
export function createInventoryActionTransport({ clock, sessionRef, validateContext, validateLease, getGamePort, getWindowAccess, getHotbarSelection, onSubmitted, onUncertain, onHotbarUncertain, blockInteraction, blockWork, recovery }) {
  if (!sessionRef || [clock?.nowMonoMs, validateContext, validateLease, getGamePort, onSubmitted, onUncertain].some(port => typeof port !== 'function')) {
    throw new TypeError('库存发送桥需要会话、时钟、控制验证和效果登记端口。');
  }
  /** @type {WeakMap<object,{token:object,guard:ReturnType<typeof createSendGuard>}>} */ const guards = new WeakMap();
  /** @type {WeakMap<Intent,ClosingWindow>} */ const windowCloses = new WeakMap();
  /** @type {WeakMap<Intent,HotbarBinding>} */ const hotbars=new WeakMap();
  /** @type {WeakMap<object,ClickBinding>} */ const bindings = new WeakMap();
  /** @type {WeakMap<object,ReturnClaim>} */ const returnClaims = new WeakMap();
  /** @type {WeakSet<Lease>} */ const returnLeases = new WeakSet();

  /** @param {Context} context @returns {Validity} */
  function contextValidity(context) {
    if (!context || context.sessionRef !== sessionRef || context.clock !== clock) return { valid: false, reason: 'wrongSession' };
    if (context.signal.aborted) return { valid: false, reason: 'cancelled' };
    if (clock.nowMonoMs() >= context.deadlineMonoMs) return { valid: false, reason: 'expired' };
    return validateContext(context);
  }
  /** @param {ClickBinding} binding */
  function cursorValidity(binding) {
    if(binding.command.quickMove && (binding.command.windowId<=0 || binding.command.slot!==2 || binding.command.button!==0))throw new TypeError('快速取回需要当前炉的成品槽。');
    if(binding.command.windowId>0&&binding.command.slot<10){
      const window=getWindowAccess?.()?.window()??null;
      if(!window?.window||window.window.windowId!==binding.command.windowId)throw new TypeError('容器槽位缺少当前窗口来源。');
      if(binding.command.quickMove && !isFurnaceType(window.window.layout.type))throw new TypeError('快速取回只适用于炉的成品槽。');
      if(binding.command.slot<3 && isFurnaceType(window.window.layout.type) &&
        !qualifiesFurnaceClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('炉槽缺少当前工作站事务的资格。');
      if(window.window.layout.type==='minecraft:crafting'&&
        !qualifiesCraftingClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('工作台槽位缺少专用制作资格。');
    }
    const proof = requireInventorySlotSource(binding.command.cursor), scope = proof.scope;
    if (scope.sessionRef !== sessionRef || scope.epoch !== binding.context.epoch || scope.dimensionEpoch !== binding.context.dimensionEpoch ||
        proof.source.slot !== -1) throw new TypeError('点击光标不属于当前动作的真实光标来源。');
    return proof;
  }
  /** @param {Intent} intent @param {Context} context @param {object} token @returns {ClickBinding|null} */
  function bindingFor(intent, context, token) {
    const binding = bindings.get(intent), current = getGamePort();
    if (!binding || binding.context !== context || binding.token !== token || binding.done ||
        !current || guards.get(current.issuerPort)?.token !== token) return null;
    return binding;
  }
  /** @param {ClickBinding} binding @param {Intent} intent */
  function registerUncertain(binding, intent) {
    if (!binding.attempted || binding.uncertainRegistered) return;
    binding.uncertainRegistered = true;
    try { binding.effectRef = effectReference(onUncertain(intent, binding.context, binding.command, binding.effectRef)); }
    catch (error) { binding.reason = 'effectRegistrationFailed'; throw error; }
  }
  /** @param {ClickBinding} binding @param {Intent} intent */
  function registerSubmitted(binding, intent) {
    if (!binding.attempted) throw new TypeError('点击尚未实际提交。');
    try { binding.effectRef = effectReference(onSubmitted(intent, binding.context, binding.command)); }
    catch (error) { binding.reason = 'effectRegistrationFailed'; throw error; }
    binding.submitted = true;
  }
  /** @param {InventorySnapshot} before @param {InventorySnapshot} current */
  function sameWindow(before, current) {
    return before.windowId === current.windowId && before.generation === current.generation &&
      ['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision'].every(key =>
        Reflect.get(before.scope,key) === Reflect.get(current.scope,key));
  }
  /** @param {object} token @param {CleanupContext} cleanup @returns {Validity} */
  function validateReturn(token, cleanup) {
    const claim = returnClaims.get(token);
    if (!recovery || !claim || claim.state === 'closed') return { valid:false,reason:'unissuedInventoryReturn' };
    const context = recovery.validateCleanup(cleanup), lease = recovery.validateLease(claim.reservation, cleanup);
    if (!context.valid || !lease.valid) return !context.valid ? context : lease;
    if (cleanup.operationRef !== claim.context.operationRef || !sameWindow(claim.before,recovery.snapshot())) return { valid:false,reason:'staleInventoryReturn' };
    return { valid:true };
  }
  /** @param {number} from @param {Context} context @param {Lease} lease @param {EquipmentAccess} [equipment] @param {number|null} [to] */
  function prepareReturn(from, context, lease, equipment, to=null) {
    if (!recovery || !contextValidity(context).valid || !context.authorizationScope.permissions.includes('window') ||
        returnLeases.has(lease) || !validateLease(lease,context,['window','hand']).valid) throw new Error('库存归还缺少有效且未使用的原租约。');
    if(equipment&&(!context.authorizationScope.permissions.includes('equipment')||!validateLease(lease,context,['window','hand','equipment']).valid))throw new Error('装备操作缺少当前装备租约。');
    const before = recovery.snapshot();
    if (before.scope.sessionRef !== context.sessionRef || before.scope.epoch !== context.epoch || before.scope.dimensionEpoch !== context.dimensionEpoch ||
        inventoryStackState(before.cursor).count !== 0) throw new Error('库存归还需要原会话的空光标。');
    predictInventoryPickup(before,from,0,equipment);
    const source = before.slots[from];
    requireInventorySlotSource(source);requireInventorySlotSource(before.cursor);
    if(to!==null){requireInventorySlotSource(before.slots[to]);predictInventoryPickup({...before,cursor:source},to,0,equipment);}
    const token = Object.freeze({}), reservation = recovery.reserveLease(lease,context);
    returnLeases.add(lease);
    returnClaims.set(token,{ context,lease,reservation,before,from,to,equipment,state:'prepared' });
    return token;
  }
  /** @param {number} from @param {number} to @param {Context} context @param {Lease} lease @param {EquipmentAccess} [equipment] */
  function prepareSwapReturn(from,to,context,lease,equipment){return prepareReturn(from,context,lease,equipment,to);}
  /** @param {Intent} intent @param {Context} context @param {object} token */
  function hotbarFor(intent,context,token) {
    const binding=hotbars.get(intent), current=getGamePort();
    if(!binding||binding.context!==context||binding.token!==token||binding.done||!current||guards.get(current.issuerPort)?.token!==token)return null;
    return getHotbarSelection?.()===binding.selection&&binding.selection.read()===binding.before?binding:null;
  }
  /** @param {number} index @param {Context} context @param {Lease} lease
   * @returns {Promise<import('../contracts/player-inventory.js').HotbarResult>} */
  async function selectHotbar(index,context,lease) {
    if(!Number.isInteger(index)||index<0||index>8)throw new RangeError('快捷栏索引必须为0至8的整数。');
    /** @type {HotbarBinding|null} */let binding=null;
    /** @type {Intent|null} */let intent=null;
    /** @type {Selection|null} */let before=null,after=null;
    let failedWrite=false;
    const selection=getHotbarSelection?.();
    if(!selection)return Object.freeze({status:'notSent',selectedHotbarSlot:null,sentToServer:false,serverCorrectionSlot:null});
    try {
      before=selection.read();
      const current=getGamePort(), record=current&&guards.get(current.issuerPort);
      if(!current||!record||!contextValidity(context).valid||!context.authorizationScope.permissions.includes('equipment')||
        !validateLease(lease,context,['equipment','hand']).valid||before.scope.sessionRef!==sessionRef||before.scope.epoch!==context.epoch||before.scope.dimensionEpoch!==context.dimensionEpoch||
        getHotbarSelection?.()!==selection||selection.read()!==before)
        return Object.freeze({status:'notSent',selectedHotbarSlot:null,sentToServer:false,serverCorrectionSlot:null});
      if(before.source==='uncertain')return Object.freeze({status:'unknown',selectedHotbarSlot:before.selected,sentToServer:false,serverCorrectionSlot:null});
      if(before.selected===index&&before.source!=='initial')return Object.freeze({status:'unchanged',selectedHotbarSlot:index,sentToServer:false,serverCorrectionSlot:null});
      intent=record.guard.issuerPort.issueIntent({kind:'equipment',targetRef:'hotbar:'+index,expectedRevision:null},context);
      binding={token:record.token,context,lease,index,selection,before,committed:null,attempted:false,sent:false,done:false};
      hotbars.set(intent,binding);
      await current.send(intent,context,lease);
    } catch(error) {
      if(binding){binding.attempted=readOrderedWriteAttempt(error)??binding.attempted;failedWrite=binding.attempted;}
    } finally {if(binding)binding.done=true;}
    try {
      if(failedWrite&&binding)selection.record(binding.committed??binding.before,index,'uncertain');
      after=getHotbarSelection?.()===selection?selection.read():null;
    } catch {after=null;}
    const corrected=after&&before&&after.lastServerInput!==before.lastServerInput?after.lastServerInput:null;
    const sent=binding?.sent===true;
    const unknown=failedWrite||sent&&!after;
    if(unknown&&intent)onHotbarUncertain?.(intent,context);
    return Object.freeze({status:unknown?'unknown':corrected&&after?.selected!==index?'corrected':
      after?.selected===index&&(sent||corrected!==null)?'selected':'notSent',selectedHotbarSlot:after?.selected??null,
      sentToServer:sent,serverCorrectionSlot:corrected?.slot??null});
  }
  /** @param {ClosingWindow} target @param {object} token */
  function currentClose(target, token) {
    const port = getGamePort();
    if (target.token !== token || !port || guards.get(port.issuerPort)?.token !== token ||
        getWindowAccess?.() !== target.access || target.context.signal.aborted) return false;
    const opened = target.access.window()?.window;
    return opened?.windowRef === target.reference && opened.windowId === target.windowId && opened.cursor?.kind === 'empty' && hasEmptyCraftingInputs(opened);
  }
  /** @param {string} reference @param {Context} context @param {Lease} lease */
  async function sendWindowClose(reference, context, lease) {
    const port = getGamePort(), access = getWindowAccess?.();
    const guard = port && guards.get(port.issuerPort), opened = access?.window()?.window;
    if (!guard || !port || !access || !opened || opened.windowRef !== reference || opened.cursor?.kind !== 'empty' || !hasEmptyCraftingInputs(opened))
      return { closed: false, sent: false, uncertain: false };
    const target = { token: guard.token, context, lease, access, reference, windowId: opened.windowId, attempted: false, sent: false, closed: false };
    const intent = guard.guard.issuerPort.issueIntent({ kind: 'window', targetRef: reference, expectedRevision: null }, context);
    windowCloses.set(intent, target);
    try { await port.send(intent, context, lease); }
    catch (error) { target.attempted = readOrderedWriteAttempt(error) ?? target.attempted; }
    finally { windowCloses.delete(intent); }
    return { closed: target.closed, sent: target.sent, uncertain: target.attempted && !target.closed };
  }
  /** @param {(intent:Intent)=>unknown} writer */
  function createGameGuard(writer) {
    if (typeof writer !== 'function') throw new TypeError('库存写入需要当前连接的同步写端。');
    const token = Object.freeze({});
    const guard = createSendGuard({ clock, sessionRef, validateContext: contextValidity, validateLease,
      validateEffect: (intent, context) => {
        if(intent.kind==='dig'||intent.kind==='place')return blockWork?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleBlockWork'};
        if(intent.kind==='interact')return blockInteraction?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleBlockHit'};
        const close = windowCloses.get(intent);
        if (close) return close.context === context && currentClose(close, token) ? { valid: true } : { valid: false, reason: 'staleWindow' };
        if(intent.kind==='equipment')return hotbarFor(intent,context,token)?{valid:true}:{valid:false,reason:'staleHotbarSelection'};
        const binding = bindingFor(intent, context, token);
        if (!binding || intent.kind !== 'window') return { valid: false, reason: 'unboundInventoryClick' };
        try { cursorValidity(binding); return { valid: true }; }
        catch { return { valid: false, reason: 'staleInventoryCursor' }; }
      },
      checkMovement: () => ({ valid: true }), validateClaim:(claim,context)=>blockWork?.validClaim(claim,context)?{valid:true}:{valid:false,reason:'unboundConstructionClaim'},
      writer: intent => {
        if((intent.kind==='dig'||intent.kind==='place')&&blockWork)return blockWork.write(intent,writer);
        if(intent.kind==='interact'&&blockInteraction)return blockInteraction.write(intent,writer);
        const close = windowCloses.get(intent);
        if (close) {
          if (close.attempted || !currentClose(close, token) || !contextValidity(close.context).valid ||
              !validateLease(close.lease, close.context, ['window','hand']).valid || !currentClose(close, token) ||
              clock.nowMonoMs() >= Math.min(close.context.deadlineMonoMs, close.lease.expiresAtMonoMs) || close.context.signal.aborted || close.lease.state !== 'granted') throw new Error('关闭的窗口、光标或租约已变化。');
          try {
            const receipt = writer(intent);
            close.attempted = readOrderedWriteAttempt(receipt) === true;
            if (!close.attempted) throw new Error('关窗缺少写入收据。');
            return receipt;
          } catch (error) { close.attempted = readOrderedWriteAttempt(error) ?? close.attempted; throw error; }
        }
        if(intent.kind==='equipment'){
          const key=hotbars.get(intent);
          if(!key||!hotbarFor(intent,key.context,token))throw new Error('快捷栏来源在发送前已经改变。');
          if(!contextValidity(key.context).valid||!validateLease(key.lease,key.context,['equipment','hand']).valid||key.context.signal.aborted||key.lease.state!=='granted')throw new Error('快捷栏选择的最终写入资格已失效。');
          try {
            const receipt=writer(intent); key.attempted=readOrderedWriteAttempt(receipt)===true;
            if(!key.attempted)throw new Error('快捷栏选择缺少实际写入收据。');
            return receipt;
          } catch(error){key.attempted=readOrderedWriteAttempt(error)??key.attempted;throw error;}
        }
        const binding = bindings.get(intent);
        if (!binding || !bindingFor(intent, binding.context, token)) throw new TypeError('点击不属于当前连接队头。');
        const allowed = /** @type {unknown} */ (binding.fence.beforeSend());
        if (types.isPromise(allowed)) void allowed.catch(() => {});
        if (allowed !== true) { binding.reason = 'clickFenceRejected'; throw new TypeError('点击窗口已改变。'); }
        const validity = binding.returning ? validateReturn(binding.returning.claim,binding.returning.cleanup) : contextValidity(binding.context);
        const lease = binding.returning ? validity : validateLease(binding.lease, binding.context, binding.fence.equipment?['window','hand','equipment']:['window', 'hand']);
        if (!validity.valid || !lease.valid) { binding.reason = !validity.valid ? validity.reason : !lease.valid ? lease.reason : 'sendRejected'; throw new TypeError('点击最终资格已失效。'); }
        cursorValidity(binding);
        if (!bindingFor(intent, binding.context, token)) throw new TypeError('点击连接在最终验证时已经切换。');
        try {
          const receipt = writer(intent);
          binding.attempted = readOrderedWriteAttempt(receipt) === true;
          if (!binding.attempted) throw new TypeError('点击写端缺少实际写入收据。');
          return receipt;
        } catch (error) {
          binding.attempted = readOrderedWriteAttempt(error) ?? binding.attempted;
          throw error;
        }
      },
      onSubmitted: (intent, context) => {
        if(intent.kind==='dig'||intent.kind==='place'){blockWork?.submitted(intent,context,false);return;}
        if(intent.kind==='interact'){blockInteraction?.submitted(intent,context,false);return;}
        const close = windowCloses.get(intent);
        if (close) { close.sent = true; close.closed = close.access.closeWindow(close.reference); return; }
        const hotbar=hotbars.get(intent);
        if(hotbar){hotbar.sent=true;hotbar.committed=hotbar.selection.record(hotbar.before,hotbar.index,'sent');return;}
        const binding = bindings.get(intent);
        if (!binding) throw new TypeError('点击缺少发送绑定。');
        registerSubmitted(binding,intent);
      },
      onUncertainEffect: (intent, context) => {
        if(intent.kind==='dig'||intent.kind==='place'){blockWork?.submitted(intent,context,true);return;}
        if(intent.kind==='interact'){blockInteraction?.submitted(intent,context,true);return;}
        const binding = bindings.get(intent);
        if (binding) registerUncertain(binding, intent);
      },
      ...(recovery?{cleanup:{validateContext:recovery.validateCleanup,
        validateClaim:(claim,cleanup)=>blockWork?.validAbort(claim,cleanup)?{valid:true}:validateReturn(claim,cleanup),allowDigAbort:blockWork?.validAbort,
        onSubmitted:(/** @type {Intent} */ intent)=>{if(intent.kind==='dig')return;const binding=bindings.get(intent);if(!binding)throw new Error('库存归还缺少发送绑定。');registerSubmitted(binding,intent);},
        onUncertainEffect:(/** @type {Intent} */ intent)=>{const binding=bindings.get(intent);if(binding)registerUncertain(binding,intent);}}}:{}),
    });
    guards.set(guard.issuerPort, { token, guard });
    return guard;
  }
  /** @param {Intent} intent @param {Context} context */
  function encodeEffect(intent, context) {
    if((intent.kind==='dig'||intent.kind==='place')&&blockWork)return blockWork.encode(intent,context);
    if(intent.kind==='interact'&&blockInteraction)return blockInteraction.encode(intent,context);
    const close = windowCloses.get(intent);
    if (close) {
      if (close.context !== context || !currentClose(close, close.token)) throw new Error('关窗命令不属于当前窗口。');
      return Object.freeze({ name: 'close_window', params: Object.freeze({ windowId: close.windowId }) });
    }
    const current = getGamePort(), record = current && guards.get(current.issuerPort);
    if(intent.kind==='equipment'){
      const hotbar=record&&hotbarFor(intent,context,record.token);
      if(!hotbar||hotbar.attempted||!contextValidity(context).valid)throw new Error('快捷栏选择缺少当前连接的未消费指令。');
      return { name:'held_item_slot',params:{slotId:hotbar.index} };
    }
    const binding = record && bindingFor(intent, context, record.token);
    const validity = contextValidity(context);
    if (!binding || !validity.valid || binding.attempted) throw new TypeError('点击缺少当前连接的未消费发送绑定。');
    cursorValidity(binding);
    return binding.packet;
  }
  /** @param {Intent} intent @param {CleanupContext} cleanup */
  function encodeCleanupEffect(intent,cleanup) {
    if(intent.kind==='dig'&&blockWork)return blockWork.encodeAbort(intent,cleanup);
    const binding = bindings.get(intent), returning = binding?.returning;
    if (!binding || !returning || returning.cleanup !== cleanup || binding.done || binding.attempted ||
        !bindingFor(intent,binding.context,binding.token) || !validateReturn(returning.claim,cleanup).valid) throw new Error('库存归还缺少当前清理绑定。');
    cursorValidity(binding);return binding.packet;
  }
  /** @param {Command} input @param {Context} context @param {Lease} lease @param {Fence} fence
   * @returns {Promise<import('../contracts/inventory-transaction.js').InventoryClickSubmission>} */
  async function sendClick(input, context, lease, fence) {
    let binding = /** @type {ClickBinding|null} */ (null);
    let intent = /** @type {Intent|null} */ (null);
    try {
      const validity = contextValidity(context);
      if (!validity.valid) return Object.freeze({ status: 'notSent', reason: validity.reason, effectRef: null });
      const current = getGamePort(), record = current && guards.get(current.issuerPort);
      if (!current || !record || current.transactionPort !== record.guard.transactionPort) return Object.freeze({ status: 'notSent', reason: 'gameNotReady', effectRef: null });
      const fields=['windowId','stateId','slot','button','cursor'];
      let data;
      try{data=readDataRecord(input,fields);}
      catch{
        data=readDataRecord(input,[...fields,'quickMove']);
        if(data.quickMove!==true)throw new TypeError('炉快速取回资格无效。');
      }
      if (!Number.isInteger(data.windowId) || /** @type {number} */ (data.windowId) < 0 || /** @type {number} */ (data.windowId) > 255 ||
          !Number.isInteger(data.stateId) || /** @type {number} */ (data.stateId) < -2147483648 || /** @type {number} */ (data.stateId) > 2147483647 ||
          !Number.isInteger(data.slot) || /** @type {number} */ (data.slot) < 0 || /** @type {number} */ (data.slot) > 32767 ||
          data.button !== 0 && data.button !== 1 || !fence || typeof fence.beforeSend !== 'function') throw new TypeError('点击字段不符合固定窗口契约。');
      const command = Object.freeze(/** @type {Command} */ (data));
      binding = { token: record.token, context, lease, command, fence, packet: { name: '', params: {} }, attempted: false,
        submitted: false, uncertainRegistered: false, done: false, effectRef: null, reason: null };
      cursorValidity(binding);
      const cursor = command.cursor;
      const cursorItem = cursor.kind === 'empty' ? Object.freeze({ itemCount: 0 }) :
        cursor.kind === 'resolved' ? networkItemWriteReference(cursor.value) : null;
      if (cursorItem === null) throw new TypeError('点击光标物品尚未解析。');
      binding.packet = Object.freeze({ name: 'window_click', params: Object.freeze({ windowId: command.windowId, stateId: command.stateId,
        slot: command.slot, mouseButton: command.button, mode: command.quickMove?1:0, changedSlots: Object.freeze([]), cursorItem }) });
      intent = record.guard.issuerPort.issueIntent({ kind: 'window', targetRef: `inventory:${command.windowId}:${command.slot}`, expectedRevision: null }, context);
      bindings.set(intent, binding);
      await current.send(intent, context, lease);
      return Object.freeze({ status: binding.submitted ? 'sent' : binding.attempted ? 'unknown' : 'notSent',
        ...(binding.submitted ? {} : { reason: binding.reason ?? 'clickNotSubmitted' }), effectRef: binding.effectRef });
    } catch (error) {
      if (binding) {
        binding.attempted = readOrderedWriteAttempt(error) ?? binding.attempted;
        if (intent) { try { registerUncertain(binding, intent); } catch {} }
      }
      return Object.freeze({ status: binding?.attempted ? 'unknown' : 'notSent', reason: binding?.reason ?? 'clickSendFailed', effectRef: binding?.effectRef ?? null });
    } finally { if (binding) binding.done = true; }
  }
  /** @param {object} token @param {CleanupContext} cleanup @param {Fence} fence
   * @returns {Promise<import('../contracts/inventory-transaction.js').InventoryClickSubmission>} */
  async function sendReturn(token,cleanup,fence) {
    const claim = returnClaims.get(token);
    let binding = /** @type {ClickBinding|null} */ (null), intent = /** @type {Intent|null} */ (null);
    try {
      if (!recovery || !claim || claim.state !== 'prepared' || !validateReturn(token,cleanup).valid) throw new Error('库存归还资格无效。');
      const current = getGamePort(), guard = current && guards.get(current.issuerPort);
      if (!current?.sendCleanupReturn || !guard?.guard.cleanupPort) throw new Error('库存归还发送入口尚未装配。');
      const before = recovery.snapshot();
      let original = inventoryStackState(claim.before.slots[claim.from]);
      const carried = inventoryStackState(before.cursor), target = inventoryStackState(before.slots[claim.from]);
      if(claim.to!==null&&target.count===0){
        const other=inventoryStackState(claim.before.slots[claim.to]);
        if(other.count>0&&sameInventoryStackState(carried,other)&&sameInventoryStackState(inventoryStackState(before.slots[claim.to]),original))original=other;
      }
      if (!carried.stack || !sameInventoryItem(carried.stack,original.stack) || carried.count + target.count > original.count ||
          target.stack && !sameInventoryItem(target.stack,carried.stack) || carried.count + target.count > Math.min(99,inventoryMaxStackSize(carried.stack)) || before.stateId === null) {
        throw new Error('库存归还必须匹配原物品、数量和原槽容量。');
      }
      const cursor = before.cursor;if(!cursor)throw new Error('库存光标尚未同步。');
      const command = Object.freeze({windowId:before.windowId,stateId:before.stateId,slot:claim.from,button:/** @type {const} */(0),cursor});
      claim.state = 'sending';
      const finalFence = Object.freeze({beforeSend:()=>{
        const latest=recovery.snapshot();
        if(claim.equipment && claim.from===claim.equipment.slot && (claim.equipment.armor||claim.from===45) && predictInventoryPickup(latest,claim.from,0,claim.equipment).cursor.count!==0)return false;
        return validateReturn(token,cleanup).valid && sameWindow(before,latest) && latest.stateId===before.stateId &&
          latest.cursor===before.cursor && latest.slots[claim.from]===before.slots[claim.from] && fence.beforeSend()===true;
      }});
      binding = {token:guard.token,context:claim.context,lease:claim.lease,command,fence:finalFence,
        packet:Object.freeze({name:'window_click',params:Object.freeze({windowId:command.windowId,stateId:command.stateId,slot:command.slot,
          mouseButton:0,mode:0,changedSlots:Object.freeze([]),cursorItem:networkItemWriteReference(cursor.value)})}),
        attempted:false,submitted:false,uncertainRegistered:false,done:false,effectRef:null,reason:null,returning:{claim:token,cleanup}};
      intent = guard.guard.cleanupPort.issueIntent({kind:'window',targetRef:`inventory:${command.windowId}:${command.slot}`,expectedRevision:null},cleanup,token);
      bindings.set(intent,binding);
      await current.sendCleanupReturn(intent,cleanup,token);
      return Object.freeze({status:binding.submitted?'sent':binding.attempted?'unknown':'notSent',effectRef:binding.effectRef});
    } catch(error) {
      if(binding){binding.attempted=readOrderedWriteAttempt(error)??binding.attempted;if(intent){try{registerUncertain(binding,intent);}catch{}}}
      return Object.freeze({status:binding?.attempted?'unknown':'notSent',reason:binding?.reason??'inventoryReturnRejected',effectRef:binding?.effectRef??null});
    } finally {if(binding)binding.done=true;}
  }
  /** @param {object} token @param {boolean} settled */
  function releaseReturn(token,settled) {
    const claim=returnClaims.get(token);if(!claim||claim.state==='closed')return;
    claim.state='closed';returnLeases.delete(claim.lease);recovery?.releaseLease(claim.reservation,settled);
  }
  /** @param {string} targetRef @param {object} claim @param {CleanupContext} cleanup */
  async function sendBlockAbort(targetRef,claim,cleanup){
    const game=getGamePort(),guard=game&&guards.get(game.issuerPort)?.guard.cleanupPort;
    if(!game?.sendCleanupReturn||!guard||!blockWork)throw new Error('原挖掘没有可用的清理连接。');
    const intent=guard.issueIntent({kind:'dig',targetRef,expectedRevision:null},cleanup,claim);
    blockWork.bindAbort(intent,claim,cleanup);
    await game.sendCleanupReturn(intent,cleanup,claim);
  }
  return Object.freeze({ createGameGuard, encodeEffect, encodeCleanupEffect, sendBlockAbort, selectHotbar, sendWindowClose, sendClick, prepareReturn, prepareSwapReturn, validateReturn, sendReturn, releaseReturn });
}

import { types } from 'node:util';
import { createWorkstationMenuTransport } from './workstationMenuTransport.js';
import { hasEmptyWindowInputs } from '../inventory/windowClosing.js';
import { readDataRecord } from '../contracts/data-record.js';
import { createSendGuard } from '../sessions/sendGuard.js';
import { requireInventorySlotSource } from '../adapters/minecraft/networkItemSources.js';
import { networkItemWriteReference } from '../adapters/minecraft/networkItemStack.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState, inventoryMaxStackSize } from '../inventory/inventoryItem.js';
import { isFurnaceType } from '../inventory/furnace.js';
import { takeWorkstationReturn, workstationSource } from '../inventory/workstationRecovery.js';
import { predictInventoryPickup, qualifiesCraftingClick, qualifiesFurnaceClick, qualifiesMerchantClick, qualifiesStonecutterClick, qualifiesCrafterClick, boundDropSource } from '../inventory/inventoryTransactions.js';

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
/** @typedef {{context:Context,lease:Lease,reservation:object,before:InventorySnapshot,from:number,to:number|null,equipment?:EquipmentAccess,
 * pickup?:object,state:'prepared'|'sending'|'closed'}} ReturnClaim */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('../adapters/minecraft/minecraftConnectionDriver.js').createMinecraftConnectionDriver>['createConnection']>['gamePort']>} GamePort */
/** @typedef {{token:object,context:Context,lease:Lease,command:Command,fence:Fence,packet:Readonly<{name:string,params:Record<string,any>}>,attempted:boolean,submitted:boolean,uncertainRegistered:boolean,done:boolean,effectRef:object|null,reason:string|null,returning?:{claim:object,cleanup:CleanupContext}}} ClickBinding */

/** @typedef {Pick<ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>['inventoryPort'],'window'|'closeWindow'>} WindowAccess */
/** @typedef {{token:object,context:Context,lease:Lease,access:WindowAccess,reference:string,windowId:number,attempted:boolean,sent:boolean,closed:boolean}} ClosingWindow */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelectionPort} SelectionPort */
/** @typedef {{token:object,context:Context,lease:Lease,index:number,selection:SelectionPort,before:Selection,canSelect?:()=>boolean,committed:Selection|null,attempted:boolean,sent:boolean,done:boolean}} HotbarBinding */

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
 * registerChoice?:(intent:Intent,context:Context,uncertain:boolean)=>object,
 * onUncertain:(intent:Intent,context:Context,command:Command,previousEffectRef:object|null)=>object,onHotbarUncertain?:(intent:Intent,context:Context)=>void,
 * blockInteraction?:Pick<ReturnType<typeof import('./blockInteractionTransport.js').createBlockInteractionTransport>,'valid'|'encode'|'write'|'submitted'> &
 * Partial<Pick<ReturnType<typeof import('./blockInteractionTransport.js').createBlockInteractionTransport>,'validReset'|'bindReset'|'encodeReset'|'resetSubmitted'>>,
 * merchant?:Pick<ReturnType<typeof import('./merchantControl.js').createMerchantControl>,'owns'|'valid'|'encode'|'write'|'submitted'>,
 * launcher?:Pick<ReturnType<typeof import('./launcherControl.js').createLauncherControl>,
 *   'owns'|'valid'|'encode'|'write'|'submitted'|'bindRelease'|'validRelease'|'encodeRelease'>,
 * melee?:Pick<ReturnType<typeof import('./meleeControl.js').createMeleeControl>,'owns'|'valid'|'encode'|'write'|'submitted'>,
 * entityCare?:Pick<ReturnType<typeof import('./entityCareControl.js').createEntityCareControl>,'owns'|'valid'|'encode'|'write'|'submitted'>,
 * mount?:Pick<ReturnType<typeof import('./mountControl.js').createMountControl>,'owns'|'valid'|'encode'|'write'|'submitted'>,
 * treatment?:Pick<ReturnType<typeof import('./treatmentControl.js').createTreatmentControl>,'owns'|'valid'|'encode'|'write'|'submitted'>,
 * dismount?:Pick<ReturnType<typeof import('./dismountControl.js').createDismountControl>,'valid'|'encode'|'write'|'submitted'>,
 * wake?:Pick<ReturnType<typeof import('./wakeControl.js').createWakeControl>,'valid'|'encode'|'write'|'submitted'>,
 * chat?:Pick<ReturnType<typeof import('./chatControl.js').createChatControl>,'valid'|'encode'|'write'|'submitted'>,
 * drop?:Pick<ReturnType<typeof import('./dropControl.js').createDropControl>,'owns'|'valid'|'write'|'encode'>,
 * books?:ReturnType<typeof import('./bookTransport.js').createBookTransport>,
 * fishing?:ReturnType<typeof import('./fishingControl.js').createFishingControl>,
 * pearl?:ReturnType<typeof import('./pearlControl.js').createPearlControl>,
 * eating?:Pick<ReturnType<typeof import('./itemUseTransport.js').createItemUseTransport>,'valid'|'write'|'submitted'|'validRelease'|'bindRelease'|'encodeRelease'|'encode'>,
 * blockWork?:ReturnType<typeof import('./blockWorkTransport.js').createBlockWorkTransport>,recovery?:RecoveryPorts}} options */
export function createInventoryActionTransport({ clock, sessionRef, validateContext, validateLease, getGamePort, getWindowAccess, getHotbarSelection, onSubmitted, onUncertain, registerChoice, onHotbarUncertain, blockInteraction, blockWork, books, eating, pearl, fishing, drop, chat, wake, dismount, mount, entityCare, melee, launcher, merchant, treatment, recovery }) {
  if (!sessionRef || [clock?.nowMonoMs, validateContext, validateLease, getGamePort, onSubmitted, onUncertain].some(port => typeof port !== 'function')) {
    throw new TypeError('库存发送桥需要会话、时钟、控制验证和效果登记端口。');
  }
  /** @type {WeakMap<object,{token:object,guard:ReturnType<typeof createSendGuard>}>} */ const guards = new WeakMap();
  const menuChoices=createWorkstationMenuTransport({game:getGamePort,guard:port=>guards.get(port.issuerPort),register:registerChoice,
    valid:(context,lease)=>contextValidity(context).valid&&validateLease(lease,context,['window','hand']).valid});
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
    const window=binding.command.windowId>0?getWindowAccess?.()?.window()??null:null;
    if(window?.window?.layout.type==='minecraft:crafter_3x3'&&(binding.command.slot>=45||
       binding.command.slot<9&&!qualifiesCrafterClick(binding.fence,binding.command,binding.context,binding.lease,window)))
      throw new TypeError('合成器原料和预览不能通过普通库存点击操作。');
    if(binding.command.windowId>0&&binding.command.slot<10){
      if(!window?.window||window.window.windowId!==binding.command.windowId)throw new TypeError('容器槽位缺少当前窗口来源。');
      if(binding.command.quickMove && !isFurnaceType(window.window.layout.type))throw new TypeError('快速取回只适用于炉的成品槽。');
      if(binding.command.slot<3 && isFurnaceType(window.window.layout.type) &&
        !qualifiesFurnaceClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('炉槽缺少当前工作站事务的资格。');
      if(binding.command.slot<3&&window.window.layout.type==='minecraft:merchant'&&
        !qualifiesMerchantClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('交易格缺少原报价或支付物归还资格。');
      if(binding.command.slot<2&&window.window.layout.type==='minecraft:stonecutter'&&
        !qualifiesStonecutterClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('切石槽缺少当前加工事务的资格。');
      if(window.window.layout.type==='minecraft:crafting'&&
        !qualifiesCraftingClick(binding.fence,binding.command,binding.context,binding.lease,window))throw new TypeError('工作台槽位缺少专用制作资格。');
    }
    const proof = requireInventorySlotSource(binding.command.cursor), scope = proof.scope;
    const source=boundDropSource(binding.fence,binding.command,binding.context,binding.lease);
    if(binding.packet.name==='window_click'&&(binding.packet.params.mode===4)!==!!source)
      throw new TypeError('丢弃资格已变化。');
    if(source){
      const original=requireInventorySlotSource(source);
      const owner=original.scope;
      if(owner.sessionRef!==scope.sessionRef||owner.epoch!==scope.epoch||owner.configurationEpoch!==scope.configurationEpoch||
        owner.dimensionEpoch!==scope.dimensionEpoch||owner.entityRevision!==scope.entityRevision||original.source.slot!==binding.command.slot||![0,-2].includes(original.source.windowId))
        throw new TypeError('丢弃缺少本人原槽来源。');
    }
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
  /** @param {object} pickup @param {Context} context @param {Lease} lease */
  function prepareWorkstationReturn(pickup,context,lease){
    if(!recovery||!contextValidity(context).valid||!context.authorizationScope.permissions.includes('window')||
      returnLeases.has(lease)||!validateLease(lease,context,['window','hand']).valid)throw new Error('工作站缺少原窗口租约。');
    const before=recovery.snapshot(),from=workstationSource(pickup,context,lease,before);
    if(from===null||before.cursor?.kind!=='empty'||before.scope.sessionRef!==context.sessionRef||
      before.scope.epoch!==context.epoch||before.scope.dimensionEpoch!==context.dimensionEpoch||
      before.layout.type!=='minecraft:crafting'&&before.layout.type!=='minecraft:stonecutter'&&before.layout.type!=='minecraft:merchant'&&
       before.layout.type!=='minecraft:crafter_3x3'&&!isFurnaceType(before.layout.type))throw new Error('工作站拾取来源已失效。');
    requireInventorySlotSource(before.slots[from]);requireInventorySlotSource(before.cursor);
    const token=Object.freeze({}),reservation=recovery.reserveLease(lease,context);
    returnLeases.add(lease);
    returnClaims.set(token,{context,lease,reservation,before,from,to:null,pickup,state:'prepared'});
    return token;
  }
  /** @param {Intent} intent @param {Context} context @param {object} token */
  function hotbarFor(intent,context,token) {
    const binding=hotbars.get(intent), current=getGamePort();
    if(!binding||binding.context!==context||binding.token!==token||binding.done||!current||guards.get(current.issuerPort)?.token!==token)return null;
    return getHotbarSelection?.()===binding.selection&&binding.selection.read()===binding.before?binding:null;
  }
  /** @param {number} index @param {Context} context @param {Lease} lease @param {()=>boolean} [canSelect]
   * @returns {Promise<import('../contracts/player-inventory.js').HotbarResult>} */
  async function selectHotbar(index,context,lease,canSelect) {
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
      binding={token:record.token,context,lease,index,selection,before,canSelect,committed:null,attempted:false,sent:false,done:false};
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
    return opened?.windowRef === target.reference && opened.windowId === target.windowId && opened.cursor?.kind === 'empty' && hasEmptyWindowInputs(opened);
  }
  /** @param {string} reference @param {Context} context @param {Lease} lease */
  async function sendWindowClose(reference, context, lease) {
    const port = getGamePort(), access = getWindowAccess?.();
    const guard = port && guards.get(port.issuerPort), opened = access?.window()?.window;
    if (!guard || !port || !access || !opened || opened.windowRef !== reference || opened.cursor?.kind !== 'empty' || !hasEmptyWindowInputs(opened))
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
        if(intent.kind==='dismount')return dismount?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleRide'};
        if(intent.kind==='wake')return wake?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleSleep'};
        if(intent.kind==='chat')return chat?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleChat'};
        if(drop?.owns(intent))return drop.valid(intent,context)?{valid:true}:{valid:false,reason:'staleDropStatistics'};
        if(books?.owns(intent))return books.valid(intent,context)?{valid:true}:{valid:false,reason:'staleBook'};
        if(fishing?.owns(intent))return fishing.valid(intent,context)?{valid:true}:{valid:false,reason:'staleFishing'};
        if(pearl?.owns(intent))return pearl.valid(intent,context)?{valid:true}:{valid:false,reason:'stalePearl'};
        if(launcher?.owns(intent))return launcher.valid(intent,context)?{valid:true}:{valid:false,reason:'staleLauncher'};
        if(intent.kind==='itemUse')return eating?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleEating'};
        if(intent.kind==='dig'||intent.kind==='place')return blockWork?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleBlockWork'};
        if(merchant?.owns(intent))return merchant.valid(intent,context)?{valid:true}:{valid:false,reason:'staleMerchant'};
        if(melee?.owns(intent))return melee.valid(intent,context)?{valid:true}:{valid:false,reason:'staleMelee'};
        if(entityCare?.owns(intent))return entityCare.valid(intent,context)?{valid:true}:{valid:false,reason:'staleEntityInteraction'};
        if(mount?.owns(intent))return mount.valid(intent,context)?{valid:true}:{valid:false,reason:'staleMount'};
        if(treatment?.owns(intent))return treatment.valid(intent,context)?{valid:true}:{valid:false,reason:'staleTreatment'};
        if(intent.kind==='interact')return blockInteraction?.valid(intent,context)?{valid:true}:{valid:false,reason:'staleBlockHit'};
        if(menuChoices.owns(intent))return menuChoices.valid(intent,context,token)?{valid:true}:{valid:false,reason:'staleWindow'};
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
        if(merchant?.owns(intent))return merchant.write(intent,writer);
        if(launcher?.owns(intent))return launcher.write(intent,writer);
        if(melee?.owns(intent))return melee.write(intent,writer);
        if(entityCare?.owns(intent))return entityCare.write(intent,writer);
        if(mount?.owns(intent))return mount.write(intent,writer);
        if(treatment?.owns(intent))return treatment.write(intent,writer);
        if(intent.kind==='dismount'&&dismount)return dismount.write(intent,writer);
        if(intent.kind==='wake'&&wake)return wake.write(intent,writer);
        if(intent.kind==='chat'&&chat)return chat.write(intent,writer);
        if(drop?.owns(intent))return drop.write(intent,writer);
        if(books?.owns(intent))return books.write(intent,writer);
        if(fishing?.owns(intent))return fishing.write(intent,writer);
        if(pearl?.owns(intent))return pearl.write(intent,writer);
        if(intent.kind==='itemUse'&&eating)return eating.write(intent,writer);
        if((intent.kind==='dig'||intent.kind==='place')&&blockWork)return blockWork.write(intent,writer);
        if(intent.kind==='interact'&&blockInteraction)return blockInteraction.write(intent,writer);
        if(menuChoices.owns(intent))return menuChoices.write(intent,token,writer);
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
          if(key.canSelect&&key.canSelect()!==true)throw new Error('快捷栏选装的物品或窗口已变化。');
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
        if(intent.kind==='dismount'){dismount?.submitted(intent,context);return;}
        if(intent.kind==='wake'){wake?.submitted(intent,context);return;}
        if(intent.kind==='chat'){chat?.submitted(intent,context);return;}
        if(intent.kind==='dig'||intent.kind==='place'){blockWork?.submitted(intent,context,false);return;}
        if(drop?.owns(intent))return;
        if(books?.owns(intent)){books.submitted(intent,context,false);return;}
        if(fishing?.owns(intent)){fishing.submitted(intent,context,false);return;}
        if(pearl?.owns(intent)){pearl.submitted(intent,context,false);return;}
        if(launcher?.owns(intent)){launcher.submitted(intent,context,false);return;}
        if(intent.kind==='itemUse'){eating?.submitted(intent,context,false);return;}
        if(merchant?.owns(intent)){merchant.submitted(intent,context,false);return;}
        if(melee?.owns(intent)){melee.submitted(intent,context,false);return;}
        if(entityCare?.owns(intent)){entityCare.submitted(intent,context,false);return;}
        if(mount?.owns(intent)){mount.submitted(intent,context,false);return;}
        if(treatment?.owns(intent)){treatment.submitted(intent,context,false);return;}
        if(intent.kind==='interact'){blockInteraction?.submitted(intent,context,false);return;}
        if(menuChoices.owns(intent))return menuChoices.submitted(intent,context,false);
        const close = windowCloses.get(intent);
        if (close) { close.sent = true; close.closed = close.access.closeWindow(close.reference); return; }
        const hotbar=hotbars.get(intent);
        if(hotbar){hotbar.sent=true;hotbar.committed=hotbar.selection.record(hotbar.before,hotbar.index,'sent');return;}
        const binding = bindings.get(intent);
        if (!binding) throw new TypeError('点击缺少发送绑定。');
        registerSubmitted(binding,intent);
      },
      onUncertainEffect: (intent, context) => {
        if(intent.kind==='chat'||intent.kind==='wake'||intent.kind==='dismount')return;
        if(intent.kind==='dig'||intent.kind==='place'){blockWork?.submitted(intent,context,true);return;}
        if(drop?.owns(intent))return;
        if(books?.owns(intent)){books.submitted(intent,context,true);return;}
        if(fishing?.owns(intent)){fishing.submitted(intent,context,true);return;}
        if(pearl?.owns(intent)){pearl.submitted(intent,context,true);return;}
        if(launcher?.owns(intent)){launcher.submitted(intent,context,true);return;}
        if(intent.kind==='itemUse'){eating?.submitted(intent,context,true);return;}
        if(merchant?.owns(intent)){merchant.submitted(intent,context,true);return;}
        if(melee?.owns(intent)){melee.submitted(intent,context,true);return;}
        if(entityCare?.owns(intent)){entityCare.submitted(intent,context,true);return;}
        if(mount?.owns(intent)){mount.submitted(intent,context,true);return;}
        if(treatment?.owns(intent)){treatment.submitted(intent,context,true);return;}
        if(intent.kind==='interact'){blockInteraction?.submitted(intent,context,true);return;}
        if(menuChoices.owns(intent))return menuChoices.submitted(intent,context,true);
        const binding = bindings.get(intent);
        if (binding) registerUncertain(binding, intent);
      },
      ...(recovery?{cleanup:{validateContext:recovery.validateCleanup,
        validateClaim:(claim,cleanup)=>blockWork?.validAbort(claim,cleanup)||eating?.validRelease(claim,cleanup)||launcher?.validRelease(claim,cleanup)||fishing?.validRelease(claim,cleanup)||
          blockInteraction?.validReset?.(claim,cleanup)?{valid:true}:validateReturn(claim,cleanup),
        allowWindowReturn:(claim,cleanup)=>validateReturn(claim,cleanup).valid,allowDigAbort:blockWork?.validAbort,allowItemRelease:(claim,cleanup,target)=>
          launcher?.validRelease(claim,cleanup,target)===true||
          eating?.validRelease(claim,cleanup,target)===true||fishing?.validRelease(claim,cleanup,target)===true,
        allowLeverReset:blockInteraction?.validReset,
        onSubmitted:(intent,cleanup)=>{
          if(intent.kind==='interact')return blockInteraction?.resetSubmitted?.(intent,cleanup,false);
          if(intent.kind==='dig'||intent.kind==='itemUse')return;
          const binding=bindings.get(intent);if(!binding)throw new Error('库存归还缺少发送绑定。');registerSubmitted(binding,intent);
        },
        onUncertainEffect:(intent,cleanup)=>{
          if(intent.kind==='interact')return blockInteraction?.resetSubmitted?.(intent,cleanup,true);
          const binding=bindings.get(intent);if(binding)registerUncertain(binding,intent);
        }}}:{}),
    });
    guards.set(guard.issuerPort, { token, guard });
    return guard;
  }
  /** @param {Intent} intent @param {Context} context */
  function encodeEffect(intent, context) {
    if(merchant?.owns(intent))return merchant.encode(intent,context);
    if(launcher?.owns(intent))return launcher.encode(intent,context);
    if(melee?.owns(intent))return melee.encode(intent,context);
    if(entityCare?.owns(intent))return entityCare.encode(intent,context);
    if(mount?.owns(intent))return mount.encode(intent,context);
    if(treatment?.owns(intent))return treatment.encode(intent,context);
    if(intent.kind==='dismount'&&dismount)return dismount.encode(intent,context);
    if(intent.kind==='wake'&&wake)return wake.encode(intent,context);
    if(intent.kind==='chat'&&chat)return chat.encode(intent,context);
    if(drop?.owns(intent))return drop.encode(intent,context);
    if(books?.owns(intent))return books.encode(intent,context);
    if(fishing?.owns(intent))return fishing.encode(intent,context);
    if(pearl?.owns(intent))return pearl.encode(intent,context);
    if(intent.kind==='itemUse'&&eating)return eating.encode(intent,context);
    if((intent.kind==='dig'||intent.kind==='place')&&blockWork)return blockWork.encode(intent,context);
    if(intent.kind==='interact'&&blockInteraction)return blockInteraction.encode(intent,context);
    if(menuChoices.owns(intent))return menuChoices.encode(intent,context);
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
    if(intent.kind==='interact'&&blockInteraction?.encodeReset)return blockInteraction.encodeReset(intent,cleanup);
    if(launcher?.owns(intent))return launcher.encodeRelease(intent,cleanup);
    if(fishing?.owns(intent))return fishing.encodeRelease(intent,cleanup);
    if(intent.kind==='itemUse'&&eating)return eating.encodeRelease(intent,cleanup);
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
      const dropping=boundDropSource(fence,command,context,lease);
      binding.packet = Object.freeze({ name: 'window_click', params: Object.freeze({ windowId: command.windowId, stateId: command.stateId,
        slot: command.slot, mouseButton: command.button, mode: dropping?4:command.quickMove?1:0, changedSlots: Object.freeze([]), cursorItem }) });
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
      const slot=claim.pickup?takeWorkstationReturn(claim.pickup,fence,cleanup,before):claim.from;
      if(slot===null)throw new Error('工作站归还缺少本次光标的目标格。');
      let original = inventoryStackState(claim.before.slots[claim.from]);
      const carried = inventoryStackState(before.cursor), target = inventoryStackState(before.slots[slot]);
      if(claim.to!==null&&target.count===0){
        const other=inventoryStackState(claim.before.slots[claim.to]);
        if(other.count>0&&sameInventoryStackState(carried,other)&&sameInventoryStackState(inventoryStackState(before.slots[claim.to]),original))original=other;
      }
      if (!carried.stack || !sameInventoryItem(carried.stack,original.stack) || carried.count > original.count ||
          target.stack && !sameInventoryItem(target.stack,carried.stack) || before.stateId === null) {
        throw new Error('库存归还必须匹配原物品、数量和原槽容量。');
      }
      if(claim.pickup){
        requireInventorySlotSource(before.slots[slot]);
        if(predictInventoryPickup(before,slot,0).cursor.count>=carried.count)throw new Error('工作站归还目标已无容量。');
      }else if(carried.count+target.count>Math.min(original.count,99,inventoryMaxStackSize(carried.stack))){
        throw new Error('库存归还超过原槽数量或容量。');
      }
      const cursor = before.cursor;if(!cursor)throw new Error('库存光标尚未同步。');
      const command = Object.freeze({windowId:before.windowId,stateId:before.stateId,slot,button:/** @type {const} */(0),cursor});
      claim.state = 'sending';
      const finalFence = Object.freeze({beforeSend:()=>{
        const latest=recovery.snapshot();
        if(claim.equipment && claim.from===claim.equipment.slot && (claim.equipment.armor||claim.from===45) && predictInventoryPickup(latest,claim.from,0,claim.equipment).cursor.count!==0)return false;
        return validateReturn(token,cleanup).valid && sameWindow(before,latest) && latest.stateId===before.stateId &&
          latest.cursor===before.cursor && latest.slots[slot]===before.slots[slot] && fence.beforeSend()===true;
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
    } finally {
      if(binding)binding.done=true;
      if(claim?.pickup&&binding&&claim.state==='sending')claim.state='prepared';
    }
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
  /** @param {string} targetRef @param {object} claim @param {CleanupContext} cleanup */
  async function sendItemRelease(targetRef,claim,cleanup){
    const game=getGamePort(),guard=game&&guards.get(game.issuerPort)?.guard.cleanupPort;
    if(!game?.sendCleanupReturn||!guard||!eating&&!fishing&&!launcher)throw new Error('原物品使用动作没有可用的清理连接。');
    const intent=guard.issueIntent({kind:'itemUse',targetRef,expectedRevision:null},cleanup,claim);
    if(launcher?.validRelease(claim,cleanup,targetRef))launcher.bindRelease(intent,claim,cleanup);
    else if(fishing?.validRelease(claim,cleanup,targetRef))fishing.bindRelease(intent,claim,cleanup);
    else if(eating)eating.bindRelease(intent,claim,cleanup);
    else throw new Error('鱼竿收尾操作已失效。');
    await game.sendCleanupReturn(intent,cleanup,claim);
  }
  /** @param {string} targetRef @param {object} claim @param {CleanupContext} cleanup */
  async function sendLeverReset(targetRef,claim,cleanup){
    const game=getGamePort(),guard=game&&guards.get(game.issuerPort)?.guard.cleanupPort;
    if(!game?.sendCleanupReturn||!guard||!blockInteraction?.bindReset||!blockInteraction.encodeReset||!blockInteraction.resetSubmitted)
      throw new Error('原拉杆没有可用的复位连接。');
    const intent=guard.issueIntent({kind:'interact',targetRef,expectedRevision:null},cleanup,claim);
    blockInteraction.bindReset(intent,claim,cleanup);
    await game.sendCleanupReturn(intent,cleanup,claim);
  }
  return Object.freeze({ createGameGuard, encodeEffect, encodeCleanupEffect, sendItemRelease, sendBlockAbort, sendLeverReset, selectHotbar,
    sendChoice:menuChoices.send, sendWindowClose, sendClick, prepareReturn, prepareSwapReturn, prepareWorkstationReturn, validateReturn, sendReturn, releaseReturn });
}

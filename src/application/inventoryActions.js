import { createActionResult } from '../contracts/action-result.js';

/** @param {number} index @param {import('../contracts/player-inventory.js').HotbarResult} result */
export function inventoryHotbarResult(index,result) {
  const outcome=result.status==='unknown'?'unknown':result.status==='selected'||result.status==='unchanged'?'achieved':'unmet';
  const message=result.status==='unknown'?'选槽写入结果未确认，请先查询当前主手。':
    result.status==='corrected'?'服务器将主手调整到了其他快捷栏槽。':result.status==='notSent'?'快捷栏选择未发送。':null;
  return createActionResult(outcome,{requestedHotbarSlot:index,selectedHotbarSlot:result.selectedHotbarSlot,
    sentToServer:result.sentToServer,serverCorrectionSlot:result.serverCorrectionSlot,message});
}

const reasons = Object.freeze({
  sourceEmpty: '来源格为空。',
  sourceInsufficient: '来源格物品数量不足。',
  targetCapacityInsufficient: '目标格容量不足，无法放入指定数量。',
  sourceStackTooLarge: '物品数量超过普通槽位容量，请先在游戏中整理。',
  splitRequiresRemainder: '分栈数量必须小于来源格数量。',
  invalidQuantity: '物品数量必须为正整数。',
  specialInventoryOperationRequired: '该槽位或物品需要对应的专用操作。',
  targetFull: '目标格已满。',
  targetCapacity: '目标格容量不足，剩余物品已放回来源格。',
  incompatibleTarget: '目标格装有不同物品。',
  cursorOccupied: '光标正在持有物品，请先放回库存。',
  cursorNotRestored: '转移未完成，请查询当前库存。',
  targetChanged: '转移期间目标格发生变化，物品已放回来源格。',
  invalidTransferSlots: '请选择两个可存放物品的不同槽位。',
  serverChangedOutcome: '服务器更新了转移结果，请检查当前库存。',
  inventoryEffectUnknown: '前一次库存变化尚未确认，请先查询库存。',
  inventoryBusy: '另一个库存操作正在收尾。',
  cancelled: '转移已中断。',
  expired: '转移已超过期限。'
});

/** @typedef {{step:import('../inventory/equipment.js').EquipmentStep,result:import('../contracts/inventory-transaction.js').InventoryMoveResult|import('../contracts/inventory-transaction.js').InventorySwapResult}} EquipmentExecution */
const gearReasons=Object.freeze({equipmentItemNotFound:'当前背包和装备中没有指定物品。',equipmentControlUnavailable:'当前操作未取得装备控制。',bindingArmor:'当前装备的附魔禁止取下。',equipmentRulesUnavailable:'当前附魔规则尚未同步。',
  externalWindowActive:'请先关闭当前容器，再操作玩家装备。',ambiguousEquipment:'同名物品的组件不同，请用 from 指定来源槽。',
  wrongEquipmentSlot:'该物品不能放入指定装备槽。',itemMismatch:'指定槽中的物品与请求不符。',noEquipmentStorage:'目标库存的可用容量不足。',
  selectionUnknown:'当前主手选择未确认，请先查询快捷栏。',spectatorEquipment:'旁观模式不能更换装备。',equipmentChanged:'装备来源或目标发生变化，请重新查看。',
  inventoryUnavailable:'玩家库存尚未同步。',itemStackUnavailable:'相关物品尚未完整同步。'});
/** @param {import('../inventory/equipment.js').EquipmentPlan} plan @param {EquipmentExecution[]} executed @param {boolean} selectedChanged
 * @param {(value:object)=>import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} readProgress */
export function equipmentActionResult(plan,executed,selectedChanged,readProgress){
  /** @param {boolean} cleanupUnknown */
  function project(cleanupUnknown){
    let unknown=cleanupUnknown||plan.reason==='selectionUnknown'||plan.reason==='equipmentEffectUnknown', changed=selectedChanged, count=0, completed=0, displaced=null, reason=plan.reason;
    for(const {step,result} of executed){
      const progress=readProgress(result);
      const moved=progress?.kind==='transfer'?progress.moved:progress?.kind==='swap'?(progress.swapped?step.count:0):
        'moved' in result?result.moved:result.swapped?step.count:0;
      if(!progress&&result.status==='unknown')unknown=true;
      if(moved>0){changed=true;if(step.goal)count+=moved;if(!step.goal||step.kind==='swap')displaced=plan.displacedTo;}
      if(moved===step.count)completed++;else reason??=result.reason;
    }
    const done=!plan.reason&&completed===plan.steps.length;
    const outcome=unknown?'unknown':done?'achieved':changed?'partial':'unmet';
    const message=outcome==='achieved'?null:unknown?(count>0?`已确认转移 ${count} 件，后续装备效果尚未确认。`:'装备效果尚未确认，请先查询当前装备和库存。'):
      gearReasons[/** @type {keyof typeof gearReasons} */(reason)]??reasons[/** @type {keyof typeof reasons} */(reason)]??'装备操作未完成，请检查当前槽位。';
    return createActionResult(outcome,{equipmentSlot:plan.name,item:plan.item,fromSlot:plan.from,toSlot:plan.to,displacedToSlot:displaced,
      movedCount:unknown&&count===0?null:count,changed:unknown&&!changed?null:changed,message});
  }
  const initial=project(false);
  return createActionResult(initial.outcome,initial.data,cleanup=>project(cleanup.status!=='settled'||cleanup.unknownEffects===null||cleanup.unknownEffects.length>0));
}

/** @param {{from:number,to:number}} input @param {import('../contracts/inventory-transaction.js').InventoryMoveResult} result
 * @param {(()=>import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null)} [readProgress] */
export function inventoryTransferResult(input, result, readProgress) {
  /** @param {import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} progress @param {boolean} [recoveryUnknown] */
  function project(progress, recoveryUnknown = false) {
    if (progress && (progress.kind !== 'transfer' || progress.requested !== result.requested)) throw new TypeError('库存收尾结果与请求不一致。');
    const moved = progress?.kind === 'transfer' ? progress.moved : result.moved;
    const unknown = (result.status === 'unknown' || recoveryUnknown) && progress === null;
    /** @type {import('../contracts/action-result.js').ActionOutcome} */let outcome = 'unmet';
    if (unknown) outcome = 'unknown';
    else if (progress ? moved === result.requested : result.status === 'completed') outcome = 'achieved';
    else if (moved > 0) outcome = 'partial';
    return { outcome, data: {
      fromSlot: input.from, toSlot: input.to, requestedCount: result.requested, movedCount: moved,
      remainingCount: unknown ? null : Math.max(0, result.requested - moved),
      message: outcome === 'achieved' || result.reason === null ? null : reasons[/** @type {keyof typeof reasons} */(result.reason)] ??
        (unknown ? '转移效果尚未确认，请先查询库存。' : '库存状态已变化，请检查来源格和目标格。')
    } };
  }
  const initial = project(null);
  return createActionResult(initial.outcome, initial.data, cleanup => {
    const final = project(readProgress?.() ?? null, cleanup.status !== 'settled' || cleanup.unknownEffects === null || cleanup.unknownEffects.length > 0);
    return createActionResult(final.outcome, final.data);
  });
}

/** @param {{from:number,to:number}} input @param {import('../contracts/inventory-transaction.js').InventorySwapResult} result
 * @param {(()=>import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null)} [readProgress] */
export function inventorySwapResult(input, result, readProgress) {
  /** @param {import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} progress @param {boolean} [recoveryUnknown] */
  function project(progress, recoveryUnknown = false) {
    if (progress && progress.kind !== 'swap') throw new TypeError('交换收尾结果与请求不一致。');
    const swapped = progress?.kind === 'swap' ? progress.swapped : result.swapped;
    const unknown = (result.status === 'unknown' || recoveryUnknown) && progress === null;
    /** @type {import('../contracts/action-result.js').ActionOutcome} */let outcome = 'unmet';
    if (unknown) outcome = 'unknown';
    else if (swapped) outcome = 'achieved';
    else if (!progress && result.status === 'partial') outcome = 'partial';
    return { outcome, data: {
      fromSlot: input.from, toSlot: input.to, fromCount: result.fromCount, toCount: result.toCount,
      swapped: unknown ? null : swapped,
      message: outcome === 'achieved' ? null : unknown ? '交换效果尚未确认，请先查询库存。' :
        reasons[/** @type {keyof typeof reasons} */(result.reason)] ?? '交换未完成，请检查两个槽位。'
    } };
  }
  const initial = project(null);
  return createActionResult(initial.outcome, initial.data, cleanup => {
    const final = project(readProgress?.() ?? null, cleanup.status !== 'settled' || cleanup.unknownEffects === null || cleanup.unknownEffects.length > 0);
    return createActionResult(final.outcome, final.data);
  });
}

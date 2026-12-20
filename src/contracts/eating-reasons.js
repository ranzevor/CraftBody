/** @type {Readonly<Record<string,string>>} */
const messages=Object.freeze({
  foodUnavailable:'尚未收到有效的饥饿值，请先查询角色的生存状态。',
  foodFull:'饥饿值已满，普通食物无法食用。',
  fullFoodUnverifiable:'饥饿值已满，当前无法确认这份食物的饥饿变化。',
  foodNotFound:'背包中没有符合要求的食物，请检查物品和来源槽。',
  foodComponentsMismatch:'食物组件与指定条件不符，请检查库存中的实际组件。',
  unsupportedFood:'该物品不能按普通食物食用，请选择可直接进食的食物。',
  foodEffectsUnsupported:'当前食物的附加效果无法核对，请改选普通食物。',
  foodEffectsActive:'已有同类效果，请等待其结束或改选其他食物。',
  foodEffectsChanged:'食用期间状态效果发生变化，请先核对效果、饥饿值和库存。',
  foodConversionUnsupported:'请明确指定使用普通空碗的蘑菇煲、兔肉煲或甜菜汤，其他转换暂不支持。',
  foodSourceConflict:'指定来源与手中已有的同类物品冲突，请先整理手持物品。',
  inventoryUnavailable:'自身背包尚未同步，请先查询库存。',
  externalWindowActive:'请先关闭当前容器窗口再进食。',
  windowChanged:'排队期间窗口已变化，请核对当前背包。',
  cursorOccupied:'请先将光标上的物品放回背包。',
  itemStackUnavailable:'物品组件尚未完整同步，请核对库存。',
  selectionUnknown:'快捷栏选择尚未确认，请先核对手持物品。',
  equipmentChanged:'备餐时装备发生变化，请核对手持物品。',
  equipmentFailed:'未能将食物装备到指定手，请检查背包和手持物品。',
  restoreFailed:'未能恢复原装备，请检查快捷栏和背包。',
  handChanged:'手持食物已变化，请核对当前装备和原操作结果。',
  inventoryChanged:'物品数量或位置发生变化，请核对库存和原操作结果。',
  foodChanged:'饥饿变化与食物营养不符，请核对生存状态和原操作结果。',
  survivalRequired:'请在生存模式下进食。',
  handBusy:'角色正在使用其他物品，请先结束该动作。',
  stale:'角色或窗口已切换，请核对当前状态和原操作结果。',
  expired:'已到进食期限，请核对原操作、手持物品和当前库存。',
  cancelled:'进食已中断，请核对原操作、手持物品和当前库存。',
  sequenceExhausted:'当前连接的物品使用序号已耗尽，请重新连接。',
  notSent:'未能开始食用，请检查连接和手持物品。',
  unconfirmed:'尚未确认完整的消耗和饥饿变化，请查询原操作、库存和生存状态。'
});
export const eatingReasons=Object.freeze(Object.keys(messages));
/** @param {string|null} reason */
export function eatingMessage(reason){
  return reason===null?null:Object.hasOwn(messages,reason)?messages[reason]:messages.unconfirmed;
}

import { stonecutterWindow, currentCutInput } from './stonecutterMenu.js';
import { merchantWindow, currentPayment, sameMerchantWindow } from './merchantMenu.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-window.js').WindowState} Window */
/** @typedef {'achieved'|'unmet'|'partial'|'unknown'|'not_applicable'} Outcome */
/** @typedef {{source:number|null, item:StackState, targets:number[]}} ReturnStep */

/** @param {Outcome} outcome @param {boolean|null} closed @param {boolean} sentToServer @param {number} restoredCount @param {string|null} message */
export function windowCloseResult(outcome, closed, sentToServer, restoredCount, message) {
  return Object.freeze({ outcome, data: Object.freeze({ closed, sentToServer, restoredCount, message }) });
}

/** @typedef {Pick<Window,'layout'|'slots'|'windowId'|'lastFullSequence'|'stateId'>} WindowInputs */

/** 原版关窗会处理支付物。只接受本窗口的全量空槽或之后的清空回包。
 * @param {WindowInputs} view */
export function hasEmptyBeaconPayment(view) {
  if (view.layout.type !== 'minecraft:beacon') return true;
  const slot = view.slots[0], source = slot?.source;
  return view.windowId > 0 && view.layout.containerSlots === 1 && view.layout.playerSlotOffset === 1 &&
    view.slots.length === 37 && view.lastFullSequence !== null && view.stateId !== null &&
    slot?.kind === 'empty' && !!source && source.windowId === view.windowId && source.slot === 0 &&
    (source.kind === 'windowItems' && source.sequence === view.lastFullSequence ||
      source.kind === 'setSlot' && source.sequence > view.lastFullSequence);
}

/** 关工作台、切石机和交易窗口时会交还输入，背包满时可能掉落。仅预览的产物不算输入。
 * @param {WindowInputs} view */
export function hasEmptyWindowInputs(view) {
  return hasEmptyBeaconPayment(view) && hasEmptyCraftingInputs(view);
}

/** @param {WindowInputs} view */
function hasEmptyCraftingInputs(view) {
  if (view.layout.type === 'minecraft:merchant') return merchantWindow(view) &&
    currentPayment(view,0)?.kind === 'empty' && currentPayment(view,1)?.kind === 'empty';
  if (view.layout.type === 'minecraft:stonecutter') return currentCutInput(view)?.kind === 'empty';
  if (view.layout.type !== 'minecraft:crafting') return true;
  for (let slot = 1; slot <= 9; slot++) if (view.slots[slot]?.kind !== 'empty') return false;
  return true;
}

/** @param {WindowInputs} view @param {number} slot */
function inputSlot(view,slot) {
  return view.layout.type === 'minecraft:merchant' ? currentPayment(view,slot) : view.slots[slot];
}

/** 在首次点击前把光标和工作站输入一起计入容量，避免不同物品重复占用同一个空位。
 * @param {Snapshot} snapshot @returns {ReturnStep[]|null} */
function planReturns(snapshot) {
  const start = snapshot.layout.playerSlotOffset;
  const cutter=snapshot.layout.type==='minecraft:stonecutter';
  const merchant=snapshot.layout.type==='minecraft:merchant';
  if(merchant&&!merchantWindow(snapshot))return null;
  if(cutter&&(!stonecutterWindow(snapshot)||!currentCutInput(snapshot)))return null;
  const sources = [null, ...(snapshot.layout.type === 'minecraft:crafting' ? [1,2,3,4,5,6,7,8,9] : cutter?[0]:merchant?[0,1]:[])];
  const storage = snapshot.slots.slice(start ?? 0, (start ?? 0) + 36).map(slot =>
    slot?.kind === 'empty' || slot?.kind === 'resolved' ? inventoryStackState(slot) : null);
  /** @type {ReturnStep[]} */ const plan = [];
  for (const source of sources) {
    const slot = source === null ? snapshot.cursor : inputSlot(snapshot,source);
    if (!slot || slot.kind === 'unresolved') return null;
    const item = inventoryStackState(slot);
    if (!item.stack) continue;
    if (start === null || storage.length !== 36) return null;
    const max = Math.min(99, inventoryMaxStackSize(item.stack)), bundle = item.stack.id === 'minecraft:bundle';
    if (bundle && item.count > max) return null;
    const targets = [];
    let remaining = item.count;
    for (const useEmpty of [false,true]) {
      for (let i = 0; i < storage.length && remaining; i++) {
        const dest = storage[i];
        if (!dest || (dest.stack === null) !== useEmpty) continue;
        if (dest.stack && (bundle || !sameInventoryItem(dest.stack, item.stack))) continue;
        const placed = Math.min(remaining, max - dest.count);
        if (placed <= 0) continue;
        targets.push(start + i);
        remaining -= placed;
        storage[i] = { stack: item.stack, count: dest.count + placed };
      }
    }
    if (remaining) return null;
    plan.push({source,item,targets});
  }
  return plan;
}

/** @param {{current:()=>boolean,snapshot:()=>Snapshot,click:(slot:number,before:Snapshot)=>Promise<Click>,
 * takeInput?:(slot:number,before:Snapshot,canTake:()=>boolean)=>Promise<Click>,confirm:(click:Click)=>void,
 * send:()=>Promise<{sent:boolean,closed:boolean,uncertain:boolean}>}} ports */
export async function closeWithEmptyCursor({ current, snapshot, click, takeInput, confirm, send }) {
  let restored = 0, changed = false;
  const stop = (/** @type {string} */ message) => windowCloseResult(changed ? 'partial' : 'unmet', false, false, restored, message);
  const unknown = (/** @type {string} */ message) => windowCloseResult('unknown', null, false, restored, message);
  if (!current()) return stop('目标窗口已改变。');
  let before = snapshot();
  const paymentBlocked = () => stop('信标支付槽未确认清空，窗口保持打开。');
  if (!hasEmptyBeaconPayment(before)) return paymentBlocked();
  const plan = planReturns(before);
  if (!plan || !takeInput && plan.some(step => step.source !== null)) return stop('当前背包无法确认可收回全部物品，窗口保持打开。');
  const initial = before;
  const sameWindow = (/** @type {Snapshot} */ s) => initial.layout.type === 'minecraft:merchant' ? sameMerchantWindow(initial,s) :
    s.scope === initial.scope && s.generation === initial.generation && s.windowId === initial.windowId;
  for (const step of plan) {
    if (!current()) return stop('窗口已改变或关闭请求已取消。');
    before = snapshot();
    if (!sameWindow(before)) return stop('目标窗口已改变。');
    if (step.source !== null) {
      const source = inputSlot(before,step.source);
      if (!takeInput || before.cursor?.kind !== 'empty' || source?.kind !== 'resolved' ||
          !sameInventoryStackState(inventoryStackState(source), step.item)) return stop('工作站输入或光标已经改变。');
      const canTake = () => {
        if (!current()) return false;
        const view = snapshot();
        if (!sameWindow(view) || view.cursor?.kind !== 'empty') return false;
        const remaining = planReturns(view)?.find(part => part.source === step.source);
        return !!remaining && sameInventoryStackState(remaining.item,step.item) &&
          remaining.targets.length === step.targets.length && remaining.targets.every((slot,i)=>slot===step.targets[i]);
      };
      if (!canTake()) return stop('玩家背包容量或工作站输入已经改变。');
      const taken = await takeInput(step.source, before, canTake);
      if (taken.status === 'notSent') return stop('输入格取回未提交，窗口保持打开。');
      if (taken.status !== 'confirmed' || !taken.after) return unknown('输入格取回未确认，请查看工作站和光标。');
      confirm(taken);
      if (!taken.matchesPrediction || !sameWindow(taken.after) || inputSlot(taken.after,step.source)?.kind !== 'empty' ||
          !sameInventoryStackState(inventoryStackState(taken.after.cursor), step.item)) return unknown('工作站输入或光标与取回结果不符。');
      before = taken.after;
      changed = true;
    }
    for (const target of step.targets) {
      if (!current()) return stop('窗口已改变或关闭请求已取消。');
      const latest = snapshot();
      if (!sameWindow(latest) || latest.cursor !== before.cursor || latest.slots[target] !== before.slots[target]) {
        return stop('光标或目标槽已改变，请重新查看窗口。');
      }
      const dest = inventoryStackState(latest.slots[target]), carried = inventoryStackState(latest.cursor);
      if (!carried.stack || !sameInventoryItem(carried.stack, step.item.stack) ||
          dest.stack && !sameInventoryItem(dest.stack, carried.stack) || dest.count >= Math.min(99, inventoryMaxStackSize(carried.stack))) {
        return stop('归还目标已不能收下该物品，请重新查看窗口。');
      }
      const result = await click(target, latest);
      if (result.status === 'notSent') return stop('物品归还未提交，窗口保持打开。');
      if (result.status !== 'confirmed' || !result.before || !result.after) return unknown('物品归还结果未确认，已停止关闭。');
      confirm(result);
      if (!result.matchesPrediction || !sameWindow(result.after)) return unknown('物品归还结果与当前槽位不符。');
      const after = inventoryStackState(result.after.cursor);
      if (after.stack && !sameInventoryItem(step.item.stack, after.stack) || after.count >= carried.count) return unknown('光标内容已变化，已停止关闭。');
      restored += carried.count - after.count;
      changed = true;
      before = result.after;
      if (after.count === 0) break;
    }
    if (before.cursor?.kind !== 'empty') return stop('光标还有未归还的物品。');
  }
  if (!current()) return stop('目标窗口或发送资格已改变。');
  const last = snapshot();
  if (!hasEmptyBeaconPayment(last)) return paymentBlocked();
  if (!sameWindow(last) || last.cursor?.kind !== 'empty' || !hasEmptyCraftingInputs(last)) return stop('光标或工作站输入仍有物品，窗口保持打开。');
  const receipt = await send();
  if (receipt.uncertain) return windowCloseResult('unknown', null, receipt.sent, restored, '关闭包结果未确认。');
  if (!receipt.closed) return stop('目标窗口或发送资格已改变。');
  return windowCloseResult('achieved', true, receipt.sent, restored, null);
}

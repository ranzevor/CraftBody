import { randomUUID } from 'node:crypto';
import { nearbyWorkstations, readBook, readWindow } from './workstationAccess.js';
import { createActionResult } from '../contracts/action-result.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { craftBatchCount, unavailableCraft } from '../inventory/crafting.js';
import { readBuiltinItemPrototype } from '../rules/itemRules.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>} Transactions */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/player-application.js').CraftActionRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').CraftResult} Result */
/** @typedef {import('../contracts/action-result.js').ActionOutcome} Outcome */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {ReturnType<typeof import('../inventory/windowClosing.js').windowCloseResult>} Closed */
/** @typedef {Readonly<{block?:string|null,windowRef?:string|null,reason?:string|null,sentToServer?:boolean}>} OpenData */
const table = 'minecraft:crafting_table';

/** @param {{getDomain:()=>Domain|null,transactions:Pick<Transactions,'craft'>,
 * valid:(context:Context,lease:Lease)=>boolean,open:(position:Position,context:Context,lease:Lease,block:string)=>Promise<Action>,
 * close:(ref:string,context:Context,lease:Lease)=>Promise<Closed>,confirm:(click:import('../contracts/inventory-transaction.js').InventoryClickResult)=>void}} ports */
export function createCraftingControl(ports) {
  /** @type {{domain:Domain,reference:string,position:Position}|null} */ let known = null;
  /** @type {ReturnType<Domain['recipePort']['snapshot']>['recipes']|null} */ let source = null;
  /** @type {Map<string,string>} */ const ids = new Map();
  /** @type {Map<string,string>} */ const refs = new Map();
  /** @type {Set<()=>void>} */ const changes = new Set();

  /** @param {Domain} domain @param {Position} position @param {Action} action */
  function remember(domain, position, action) {
    const data = /** @type {OpenData} */ (action.data);
    if (action.outcome === 'achieved' && data.block === table && data.windowRef &&
        readWindow(domain)?.windowRef === data.windowRef) {
      known = {domain, reference: data.windowRef, position: Object.freeze({...position})};
    }
  }
  function observe() { for (const read of changes) read(); }
  function disconnect() {
    known = null; source = null; ids.clear(); refs.clear(); observe();
  }

  /** @param {Domain} domain @param {string} reference @param {Context} context @param {()=>boolean} current */
  async function waitForItems(domain, reference, context, current) {
    const read = () => {
      if (!current()) return false;
      const menu = readWindow(domain);
      if (menu?.windowRef !== reference || menu.layout.type !== 'minecraft:crafting') return false;
      return menu.lastFullSequence === null ? null : true;
    };
    const existing = read();
    if (existing !== null) return existing;
    return new Promise(/** @param {(ok:boolean)=>void} resolve */ resolve => {
      let disarm = () => {};
      const finish = (/** @type {boolean} */ ok) => {
        disarm(); changes.delete(check); context.signal.removeEventListener('abort', abort); resolve(ok);
      };
      const abort = () => finish(false);
      const check = () => { try { const ok = read(); if (ok !== null) finish(ok); } catch { finish(false); } };
      disarm = context.clock.scheduleAt(context.deadlineMonoMs, abort);
      changes.add(check); context.signal.addEventListener('abort', abort, {once:true}); check();
    });
  }

  /** @param {Request} input @param {Context} context @param {Lease} lease */
  async function craft(input, context, lease) {
    const domain = ports.getDomain();
    const requested = input.x === undefined || input.y === undefined || input.z === undefined ? null : {x:input.x,y:input.y,z:input.z};
    const request = {...input, item:resourceLocation(input.item),
      ...(input.recipeId === undefined ? {} : {recipeId:resourceLocation(input.recipeId)})};
    /** @type {Position|null} */ let target = requested;
    /** @type {string|null} */ let reference = null;
    /** @type {string|null} */ let recipeRef = null;
    /** @type {boolean|null} */ let closed = null;
    let owned = false;
    const current = () => ports.getDomain() === domain && ports.valid(context,lease);
    /** @param {Result} result @param {Outcome} [override] @param {string|null} [reason] */
    function outcome(result, override, reason = result.reason) {
      const state = override ?? (result.status === 'completed' ? 'achieved' : result.status === 'notSent' ? 'unmet' : result.status);
      const {item,recipeId,requestedBatches,completedBatches,craftedCount,storedCount,consumed,remainders} = result;
      const active = reference !== null && ports.getDomain() === domain && readWindow(domain)?.windowRef === reference;
      return createActionResult(state, {item,recipeId,recipeRef,requestedBatches,completedBatches,craftedCount,storedCount,
        consumed,remainders,workstation:target,windowRef:active ? reference : null,windowClosed:!active && closed === false ? null : closed,reason});
    }
    /** @param {string} why @param {Outcome} [status] */
    const fail = (why, status) => outcome(unavailableCraft(request,why), status);
    if (!domain || !current()) return fail('workstationUnavailable');
    let mode;
    try { mode = domain.playerPort.snapshot().abilities.gamemode; }
    catch { return fail('playerModeUnavailable'); }
    if (![0,1,2].includes(mode)) return fail(mode === 3 ? 'spectatorCrafting' : 'playerModeUnavailable');
    const book = readBook(domain);
    if (!book?.complete) return fail('recipesUnavailable');
    if (source !== book.recipes) { source = book.recipes; ids.clear(); refs.clear(); }
    if (input.recipeRef !== undefined) {
      const id = ids.get(input.recipeRef);
      if (!id || request.recipeId !== undefined && request.recipeId !== id) return fail('staleRecipeRef');
      request.recipeId = id;
    }
    const matching = book.recipes.filter(recipe => (recipe.kind === 'shaped' || recipe.kind === 'shapeless') &&
      recipe.result?.id === request.item && (!request.recipeId || recipe.id === request.recipeId));
    if (!matching.length) return fail('recipeUnavailable');
    if (!matching.some(recipe => recipe.result && craftBatchCount(request, recipe.result.count) > 0)) return fail('overproduction');
    const opened = readWindow(domain);
    if (input.windowRef !== undefined && opened?.windowRef !== input.windowRef) return fail('staleWindow');
    if (opened) {
      if (opened.layout.type !== 'minecraft:crafting') return fail('windowInUse');
      const position = known?.domain === domain && known.reference === opened.windowRef ? known.position : null;
      if (requested && (!position || requested.x !== position.x || requested.y !== position.y || requested.z !== position.z)) return fail('workstationMismatch');
      reference = opened.windowRef; target = position; closed = false;
    } else {
      let failure = 'workstationUnavailable';
      const candidates = requested ? [requested] : nearbyWorkstations(domain, context, current, name => name === table);
      for await (const p of candidates) {
        if (!current()) return fail('craftingScopeChanged');
        const action = await ports.open(p, context, lease, table);
        const data = /** @type {OpenData} */ (action.data);
        if (action.outcome === 'achieved' && data.block === table && data.windowRef) {
          reference = data.windowRef; target = p; owned = true; closed = false;
          break;
        }
        failure = data.reason ?? failure;
        if (action.outcome === 'unknown' || data.sentToServer) { target = p; return fail(failure,'unknown'); }
      }
      if (!reference) return fail(failure);
    }
    const ref = reference;
    const valid = () => {
      if (!current() || readWindow(domain)?.windowRef !== ref) return false;
      try { return domain.playerPort.snapshot().abilities.gamemode === mode &&
        (!target || domain.worldPort.readBlock(target,context).value?.rule?.name === table); }
      catch { return false; }
    };
    const sameBook = () => {
      if (ports.getDomain() !== domain) return false;
      const live = readBook(domain);
      return live?.recipes === book.recipes && live.revision === book.revision && live.configurationEpoch === book.configurationEpoch;
    };
    let result = unavailableCraft(request,'craftingWindowUnavailable');
    if (await waitForItems(domain,ref,context,valid) && sameBook()) {
      result = await ports.transactions.craft(request,context,lease,{recipes:domain.recipePort.snapshot,
        current:() => valid() && sameBook(),remainder:id=>readBuiltinItemPrototype(id)?.craftingRemainder,
        defaultMaxStackSize:id=>readBuiltinItemPrototype(id)?.maxStackSize,
        selectedHotbar:()=>{
          const selection=domain.inventoryPort.selection.read();
          return selection.source==='server'||selection.source==='sent' ? selection.selected : null;
        },confirm:ports.confirm});
      if (result.recipeId && ports.getDomain() === domain && sameBook()) {
        recipeRef = refs.get(result.recipeId) ?? randomUUID();
        refs.set(result.recipeId,recipeRef); ids.set(recipeRef,result.recipeId);
      }
    }
    if (owned && result.status !== 'unknown') {
      if (!valid()) return outcome(result, result.craftedCount || result.status === 'partial' ? 'partial' : 'unmet',
        result.reason ?? 'workstationCleanupIncomplete');
      let close;
      try { close = await ports.close(ref,context,lease); }
      catch { closed = null; return outcome(result,'unknown','workstationCleanupIncomplete'); }
      closed = close.data.closed;
      if (close.outcome !== 'achieved') {
        const state = close.outcome === 'unknown' ? 'unknown' : (result.craftedCount || result.status === 'partial' ? 'partial' : 'unmet');
        return outcome(result,state,result.reason ?? 'workstationCleanupIncomplete');
      }
    }
    return outcome(result);
  }
  return Object.freeze({craft,observe,remember,disconnect});
}

import { randomUUID } from 'node:crypto';
import { nearbyWorkstations, readBook, readWindow, readWindowSnapshot, useWorkstation } from './workstationAccess.js';
import { createActionResult } from '../contracts/action-result.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { captureCraftSamples, craftSamplesCurrent, filterCraftRecipe } from '../inventory/craftMaterials.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { pendingMenuChoice } from './menuChoiceReceipt.js';
import { craftBatchCount, unavailableCraft } from '../inventory/crafting.js';
import { readBuiltinItemPrototype } from '../rules/itemRules.js';

/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>} Transactions */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/player-application.js').CraftActionRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').CraftResult} Result */
/** @typedef {import('../contracts/recipes.js').RecipeSnapshot} Book */
/** @typedef {import('../contracts/action-result.js').ActionOutcome} Outcome */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {ReturnType<typeof import('../inventory/windowClosing.js').windowCloseResult>} Closed */
/** @typedef {Readonly<{block?:string|null,windowRef?:string|null,reason?:string|null,sentToServer?:boolean}>} OpenData */
const workbench = 'minecraft:crafting_table', cutter='minecraft:stonecutter';

/** @param {import('./workstationAccess.js').WorkstationPorts & {transactions:Pick<Transactions,'craft'> & Partial<Pick<Transactions,'workstationProgress'|'cut'|'canReturnWindowInputs'>>,
 * sendChoice?:import('../contracts/inventory-transaction.js').SendMenuChoice,confirmChoice?:(effect:object,revision:number)=>boolean,
 * retain?:(context:Context,ref:string)=>void,
 * close:(ref:string,context:Context,lease:Lease)=>Promise<Closed>,confirm:(click:import('../contracts/inventory-transaction.js').InventoryClickResult)=>void}} ports */
export function createCraftingControl(ports) {
  /** @type {{domain:Domain,reference:string,position:Position}|null} */ let known = null;
  /** @type {Book|null} */ let source = null;
  /** @type {Map<string,string>} */ const ids = new Map();
  /** @type {Map<string,string>} */ const refs = new Map();
  /** @type {Set<()=>void>} */ const changes = new Set();
  /** @type {WeakMap<Context,ReturnType<typeof pendingMenuChoice>>} */const pending=new WeakMap();
  /** @param {Context} context @param {import('../contracts/kernel.js').CleanupContext} cleanup
   * @param {(value:import('../contracts/kernel.js').CleanupContext)=>boolean} valid */
  async function settleChoice(context,cleanup,valid){
    const record=pending.get(context);
    if(!record)return;
    pending.delete(context);
    await record.settle(cleanup,valid);
  }

  /** @param {Domain} domain @param {Position} position @param {Action} action */
  function remember(domain, position, action) {
    const data = /** @type {OpenData} */ (action.data);
    if (action.outcome === 'achieved' && (data.block===workbench||data.block===cutter) && data.windowRef &&
        readWindow(domain)?.windowRef === data.windowRef) {
      known = {domain, reference: data.windowRef, position: Object.freeze({...position})};
    }
  }
  function observe() { for (const read of changes) read(); }
  function disconnect() {
    known = null; source = null; ids.clear(); refs.clear(); observe();
  }
  /** @param {Book|null} live @param {Book} book */
  function sameSource(live, book) {
    return live?.complete === true && book.complete && live.recipes === book.recipes &&
      live.revision === book.revision && live.sessionEpoch === book.sessionEpoch && live.configurationEpoch === book.configurationEpoch;
  }
  /** @param {Book} book */
  function bind(book) {
    if (!sameSource(source, book)) { source = book; ids.clear(); refs.clear(); }
  }
  /** 查询与合成使用同一角色、同一份声明的引用。旧查询不能把已更新的映射切回旧配方。
   * @param {Book} book @param {string} id */
  function referenceFor(book, id) {
    const domain = ports.getDomain();
    if (!domain || !sameSource(readBook(domain), book) ||
        !book.recipes.some(row => row.id === id && (row.kind === 'shaped' || row.kind === 'shapeless' ||
          row.kind==='stonecutting'&&ports.transactions.cut&&ports.sendChoice&&ports.confirmChoice) && row.result)) return null;
    bind(book);
    const reference = refs.get(id) ?? randomUUID();
    refs.set(id, reference); ids.set(reference, id);
    return reference;
  }

  /** @param {Domain} domain @param {string} reference @param {Context} context @param {()=>boolean} current @param {string} menuType */
  async function waitForItems(domain, reference, context, current,menuType) {
    const read = () => {
      if (!current()) return false;
      const menu = readWindow(domain);
      if (menu?.windowRef !== reference || menu.layout.type !== menuType) return false;
      return menu.lastFullSequence === null||menuType===cutter&&!menu.properties.some(row=>row.property===0)?null:true;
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

  /** @param {Domain} domain @param {string} menuType */
  function inventory(domain,menuType){
    const windows=readWindowSnapshot(domain);
    if(!windows||windows.window&&windows.window.layout.type!==menuType)return null;
    return inventoryTransactionSnapshot(domain.inventoryPort.snapshot(),windows);
  }
  /** @typedef {{domain:Domain,scope:import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot['scope'],
   * generation:number,windowRef?:string|null,samples:import('../inventory/craftMaterials.js').Samples}} Selection */
  /** @param {Request} input */
  function prepare(input){return prepareBatch(input,false);}
  /** @param {Request} input */
  function prepareProcess(input){return prepareBatch(input,true);}
  /** 样本由受理时的角色和窗口签发，不能在排队后换成另一物品。
   * @param {Request} input @param {boolean} cutting @returns {import('../contracts/player-application.js').PreparedCraft} */
  function prepareBatch(input,cutting){
    /** @type {Selection|null} */let selection=null;
    const domain=ports.getDomain();
    if(domain&&input.materials)try{
      const state=inventory(domain,cutting?cutter:'minecraft:crafting');
      const samples=state&&captureCraftSamples(input.materials,state);
      if(state&&samples)selection={domain,scope:state.scope,generation:state.generation,windowRef:state.windowRef,samples};
    }catch{selection=null;}
    const sampleItems=selection?Object.freeze(Object.fromEntries(
      [...selection.samples].map(([slot,stack])=>[slot,stack.id]))):null;
    return Object.freeze({sampleItems,run:(/** @type {Context} */ context)=>produce(input,context,undefined,selection,undefined,cutting)});
  }

  /** @typedef {Readonly<{beforeOpen:()=>boolean,sent:()=>void,
   * canProduce:NonNullable<import('../contracts/inventory-transaction.js').CraftPorts['canProduce']>}>} Goal */
  /** @param {Request} input @param {Context} context @param {Lease} [held] @param {Selection|null} [selection] @param {Goal} [goal] */
  async function craft(input,context,held,selection,goal){
    return produce(input,context,held,selection,goal,false);
  }
  /** @param {Request} input @param {Context} context @param {Lease|undefined} held
   * @param {Selection|null|undefined} selection @param {Goal|undefined} goal @param {boolean} cutting */
  async function produce(input,context,held,selection,goal,cutting){
    const table=cutting?cutter:workbench,menuType=cutting?cutter:'minecraft:crafting';
    const domain = ports.getDomain();
    const requested = input.x === undefined || input.y === undefined || input.z === undefined ? null : {x:input.x,y:input.y,z:input.z};
    const request = {...input, item:resourceLocation(input.item),
      ...(input.recipeId === undefined ? {} : {recipeId:resourceLocation(input.recipeId)})};
    /** @type {Position|null} */ let target = requested;
    /** @type {string|null} */ let reference = null;
    /** @type {string|null} */ let recipeRef = null;
    /** @type {boolean|null} */ let closed = null;
    let owned = false;
    /** @type {{reason?:'expired'|'cancelled',receipt?:ReturnType<typeof pendingMenuChoice>}} */const late={};
    /** @param {Result} result @param {Outcome} [override] @param {string|null} [reason] */
    function outcome(result, override, reason = result.reason) {
      const state = override ?? (result.status === 'completed' ? 'achieved' : result.status === 'notSent' ? 'unmet' : result.status);
      const {item,recipeId,requestedBatches,completedBatches,craftedCount,storedCount,consumed,remainders} = result;
      const active = reference !== null && ports.getDomain() === domain && readWindow(domain)?.windowRef === reference;
      const facts={item,recipeId,recipeRef,requestedBatches,completedBatches,craftedCount,storedCount,
        consumed,remainders,workstation:target,windowRef:active ? reference : null,windowClosed:!active && closed === false ? null : closed,reason};
      if(!reference||storedCount===craftedCount&&result.status!=='unknown')return createActionResult(state,facts);
      return createActionResult(state,facts,cleanup=>{
        if(reason==='cutChoiceUnconfirmed'&&late.receipt?.confirmed()&&cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)
          return createActionResult('partial',{...facts,reason:late.reason});
        const recovery=ports.transactions.workstationProgress?.(context,reference);
        if(!recovery)return createActionResult(state,facts);
        const produced=recovery.batch?.craftedCount??craftedCount;
        return createActionResult(state,{...facts,...recovery.batch,storedCount:Math.min(produced,storedCount+recovery.storedCount)});
      });
    }
    /** @param {string} why @param {Outcome} [status] */
    const fail = (why, status) => outcome(unavailableCraft(request,why), status);
    if (cutting&&(!ports.sendChoice||!ports.confirmChoice||!ports.transactions.cut))return fail('workstationUnavailable');
    if (!domain || held && !ports.valid(context,held)) return fail('workstationUnavailable');
    let mode;
    try { mode = domain.playerPort.snapshot().abilities.gamemode; }
    catch { return fail('playerModeUnavailable'); }
    if (![0,1,2].includes(mode)) return fail(mode === 3 ? 'spectatorCrafting' : 'playerModeUnavailable');
    if(input.materials&&Object.values(input.materials).some(rule=>rule.likeSlot!==undefined)){
      if(!selection)return fail('materialSampleUnavailable');
      try{
        const state=inventory(domain,menuType);
        if(domain!==selection.domain||!state||state.scope!==selection.scope||state.generation!==selection.generation||
           state.windowRef!==selection.windowRef||!craftSamplesCurrent(state,selection.samples))
          return fail('materialsChanged');
      }catch{return fail('materialsChanged');}
    }
    const book = readBook(domain);
    if (!book?.complete) return fail('recipesUnavailable');
    bind(book);
    if (input.recipeRef !== undefined) {
      const id = ids.get(input.recipeRef);
      if (!id || request.recipeId !== undefined && request.recipeId !== id) return fail('staleRecipeRef');
      request.recipeId = id;
    }
    if(input.recipeRef!==undefined&&book.recipes.some(row=>row.id===request.recipeId&&
         (row.kind==='stonecutting')!==cutting))return fail('staleRecipeRef');
    const matching = book.recipes.filter(recipe => (cutting?recipe.kind==='stonecutting':recipe.kind === 'shaped' || recipe.kind === 'shapeless') &&
      recipe.result?.id === request.item && (!request.recipeId || recipe.id === request.recipeId));
    if (!matching.length) return fail('recipeUnavailable');
    const candidates=matching.filter(recipe=>filterCraftRecipe(recipe,input.materials,selection?.samples));
    if(!candidates.length)return fail('materialMismatch');
    if (!candidates.some(recipe => {
      if(!recipe.result)return false;
      const batches=craftBatchCount(request,recipe.result.count);
      return batches>0&&(!cutting||batches*recipe.result.count<=2147483647);
    })) return fail('overproduction');
    const initial = readWindowSnapshot(domain);
    if (!initial) return fail('workstationUnavailable');
    const opened = initial.window;
    if (input.windowRef !== undefined && opened?.windowRef !== input.windowRef) return fail('staleWindow');
    if (opened) {
      if (opened.layout.type !== menuType) return fail('windowInUse');
      const position = known?.domain === domain && known.reference === opened.windowRef ? known.position : null;
      if (requested && (!position || requested.x !== position.x || requested.y !== position.y || requested.z !== position.z)) return fail('workstationMismatch');
      reference = opened.windowRef; target = position; closed = false;
    }
    const sameBook = () => ports.getDomain() === domain && sameSource(readBook(domain),book);
    const required=()=>sameBook()&&(!goal||goal.beforeOpen());
    const accepts = (/** @type {string} */ name) => name === table;
    /** @param {Lease} lease @param {string} [block] @param {()=>boolean} [beforeOpen] */
    const run = async (lease,block,beforeOpen) => {
      const current = () => ports.getDomain() === domain && ports.valid(context,lease);
      if (!opened) {
        let failure = 'workstationUnavailable';
        const candidates = requested ? [{position:requested,block}] : nearbyWorkstations(domain, context, current, accepts, ports.visible);
        for await (const {position:p,block:name} of candidates) {
          const ready=()=>current() && required() && domain.playerPort.snapshot().abilities.gamemode===mode && (!beforeOpen || beforeOpen());
          if (name !== table || !ready()) return fail('craftingScopeChanged');
          const action = await ports.open(p, context, lease, table,ready);
          const data = /** @type {OpenData} */ (action.data);
          if(data.sentToServer)goal?.sent();
          if (action.outcome === 'achieved' && data.block === table && data.windowRef) {
            reference = data.windowRef; target = p; owned = true; closed = false;
            break;
          }
          failure = data.reason ?? failure;
          if (action.outcome === 'unknown' || data.sentToServer) { target = p; return fail(failure,'unknown'); }
        }
        if (!reference) return fail(failure);
      }
      if (!reference) return fail('workstationUnavailable');
      const ref = reference;
      const valid = () => {
        if (!current() || readWindow(domain)?.windowRef !== ref) return false;
        try { return domain.playerPort.snapshot().abilities.gamemode === mode &&
          (!target || domain.worldPort.readBlock(target,context).value?.rule?.name === table); }
        catch { return false; }
      };
      let result = unavailableCraft(request,'craftingWindowUnavailable');
      if (await waitForItems(domain,ref,context,valid,menuType) && sameBook()) {
        /** @type {import('../contracts/inventory-transaction.js').CraftPorts} */
        const batch={recipes:domain.recipePort.snapshot,materialSamples:selection?.samples,
          current:() => valid() && sameBook(),canProduce:goal?.canProduce,remainder:id=>readBuiltinItemPrototype(id)?.craftingRemainder,
          defaultMaxStackSize:id=>readBuiltinItemPrototype(id)?.maxStackSize,
          selectedHotbar:()=>{
            const selection=domain.inventoryPort.selection.read();
            return selection.source==='server'||selection.source==='sent' ? selection.selected : null;
          },confirm:ports.confirm};
        if(cutting){
          const {sendChoice,confirmChoice}=ports;
          if(ports.transactions.cut&&sendChoice&&confirmChoice)
            result=await ports.transactions.cut(request,context,lease,{...batch,sendChoice,confirmChoice,
              descriptionId:id=>readBuiltinItemPrototype(id)?.descriptionId,
              deferChoice:(effect,read)=>{
                if(late.receipt||pending.has(context))throw new Error('本次切石已有未确认的选择。');
                late.reason=context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':'cancelled';
                late.receipt=pendingMenuChoice(context,changes,()=>{
                  if(!sameBook()||readWindow(domain)?.windowRef!==ref||domain.playerPort.snapshot().deathObserved||
                     domain.playerPort.snapshot().abilities.gamemode!==mode)throw new Error('切石访问已改变。');
                  return read();
                },revision=>confirmChoice(effect,revision));
                pending.set(context,late.receipt);
              }});
        }else result=await ports.transactions.craft(request,context,lease,batch);
        // 已核对过的请求引用属于本次制作。末击回包到达时配方重载，不再给旧声明签发新引用。
        if(result.recipeId&&cutting&&input.recipeRef&&result.recipeId===request.recipeId)recipeRef=input.recipeRef;
        else if(result.recipeId&&ports.getDomain()===domain)recipeRef=referenceFor(book,result.recipeId);
      }
      if(owned&&cutting&&ports.transactions.canReturnWindowInputs?.(context)===false){
        ports.retain?.(context,ref);
        return outcome(result,result.status==='completed'?'partial':undefined,result.reason??'workstationChanged');
      }
      // 合成格或光标已经换物时，自动关窗会把其他来源的物品收进背包。
      if (owned && result.reason && ['cutInputOccupied','remainderChanged','workstationChanged','sourceChanged','outputCursorChanged','cursorOccupied'].includes(result.reason)) {
        ports.retain?.(context,ref);
        return outcome(result);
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
    };
    return useWorkstation(ports,context,held,{domain,mode,initial,target:requested,fixedPosition:input.fixedPosition===true,
      accepts,sameSource:required,changed:'craftingScopeChanged',run,reject:fail});
  }
  return Object.freeze({craft,prepare,prepareProcess,settleChoice,observe,remember,disconnect,referenceFor});
}

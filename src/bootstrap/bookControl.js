import { bookResult } from '../contracts/book-writing.js';
import { bookSource,planBook } from '../inventory/bookWriting.js';
import { inventoryStackState,sameInventoryItem,sameInventoryStackState } from '../inventory/inventoryItem.js';
import { pickupInventoryReady } from '../inventory/pickup.js';

/** @typedef {import('../contracts/book-writing.js').BookRequest} Request */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {Pick<Snapshot,'scope'|'generation'|'lastSequence'|'lastFullSequence'>&{entry:import('../contracts/player-inventory.js').InventorySlot}} Captured */
/** @typedef {import('./bookTransport.js').Saved} Saved */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {Pick<import('../contracts/inventory-transaction.js').HandPreparationPorts,'selection'|'snapshot'|'selectHotbar'> & {
 * getDomain:()=>Domain|null,valid:(context:Context)=>boolean,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Saved>)=>Promise<Saved>,
 * exchange:(from:number,to:number,swap:boolean,context:Context)=>Promise<{status:string}>,
 * save:ReturnType<typeof import('./bookTransport.js').createBookTransport>['save']}} Ports */

/** 非手部来源优先借用空快捷栏，避免交换容器或无法区分的同组件书。
 * @param {Snapshot} state @param {number} selected @param {Stack} source */
function stagingSlot(state,selected,source){
  const hotbar=[36+selected,...Array.from({length:9},(_,n)=>36+n)];
  return hotbar.find(i=>state.slots[i]?.kind==='empty')??hotbar.find(i=>{
    const held=inventoryStackState(state.slots[i]).stack;
    return held&&held.id!=='minecraft:bundle'&&!sameInventoryItem(held,source);
  });
}

/** @param {Ports} ports */
export function createBookControl(ports){
  /** @param {Request} input */
  function prepare(input){
    const source=ports.getDomain(),slot=input.slot;
    /** @type {Captured|null} */let captured=null;
    try{
      const state=ports.snapshot();
      const entry=state.slots[slot];
      if(source&&entry&&pickupInventoryReady(state)&&bookSource(state,slot)){
        const {scope,generation,lastSequence,lastFullSequence}=state;
        captured={scope,generation,lastSequence,lastFullSequence,entry};
      }
    }catch{captured=null;}
    /** @param {Context} context */
    return context=>run(input,context,source,captured);
  }

  /** @param {Request} input @param {Context} context @param {Domain|null} source @param {Captured|null} captured */
  async function run(input,context,source,captured){
    if(!source||!captured||source!==ports.getDomain()||!context.authorizationScope.permissions.includes('itemUse'))
      return bookResult(input,'unavailable');
    const {slot}=input,first=captured.entry,original=inventoryStackState(first);
    const plan=planBook(input,original.stack);
    if(typeof plan==='string')return bookResult(input,plan);
    let busy=false,moved=false,selected=false;
    /** @type {boolean|null} */let sent=false;
    /** @type {number|null} */let pages=null;
    const ready=()=>{
      if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs||source!==ports.getDomain()||
        !ports.valid(context)||!pickupInventoryReady(ports.snapshot(),captured))return false;
      const actor=source.playerPort.snapshot();
      return actor.scope.sessionRef===context.sessionRef&&actor.scope.epoch===context.epoch&&
        actor.scope.dimensionEpoch===context.dimensionEpoch&&actor.abilities.gamemode===0&&actor.coverage.player&&
        !actor.deathObserved&&!actor.metadataFlags.living.usingItemRequested;
    };
    const failed=()=>bookResult(input,busy?'unknown':moved||selected?'restore':'changed',sent,pages,
      busy?'unknown':moved||selected||pages!==null?'partial':'unmet');
    try{
      if(!ready())return bookResult(input,'unavailable');
      const before=ports.snapshot(),entry=before.slots[slot],initial=ports.selection();
      if(!entry||entry.source.sequence!==first?.source.sequence||!sameInventoryStackState(inventoryStackState(entry),original))
        return bookResult(input,'changed');
      if(plan.unchanged)return bookResult(input,null,false,plan.pages.length);
      const index=initial.selected;
      if(initial.source==='uncertain'||initial.scope!==before.scope||index===null)return bookResult(input,'unavailable');
      const hand=slot>=36?slot:stagingSlot(before,index,plan.source);
      if(hand===undefined)return bookResult(input,'equipment');
      const parked=inventoryStackState(before.slots[hand]);
      let active=initial,held=original,sequence=entry.source.sequence;
      /** @param {number} i @param {import('../contracts/inventory-transaction.js').InventoryStackState} expected */
      const matches=(i,expected)=>{
        const state=ports.snapshot();
        return bookSource(state,i)&&sameInventoryStackState(inventoryStackState(state.slots[i]),expected);
      };
      const current=(observing=false)=>{
        if(!ready())return false;
        const selection=ports.selection();
        if(selection!==active){
          if(!observing||selection.source!=='server'||selection.scope!==active.scope||selection.selected!==active.selected)return false;
          active=selection;
        }
        if(!observing&&ports.snapshot().slots[moved?hand:slot]?.source.sequence!==sequence)return false;
        return hand===slot||matches(moved?slot:hand,parked);
      };
      const intact=()=>current()&&matches(moved?hand:slot,held);
      const giveBack=async()=>{
        if(!moved||!intact())return !moved;
        busy=true;
        const restored=await ports.exchange(hand,slot,!!parked.stack,context);
        busy=restored.status==='unknown'||restored.status==='partial';
        if(restored.status!=='completed')return false;
        moved=false;
        sequence=ports.snapshot().slots[slot]?.source.sequence??-1;
        return intact();
      };
      if(hand!==slot){
        if(!intact())return failed();
        busy=true;
        const swapped=await ports.exchange(slot,hand,!!parked.stack,context);
        busy=swapped.status==='unknown'||swapped.status==='partial';
        if(swapped.status!=='completed')return busy?failed():bookResult(input,'equipment');
        busy=false;moved=true;
        sequence=ports.snapshot().slots[hand]?.source.sequence??-1;
        if(!intact())return failed();
      }
      if(hand!==45&&(index!==hand-36||initial.source==='initial')){
        if(!intact())return failed();
        busy=true;
        const confirmation=await ports.selectHotbar(hand-36,context,intact);
        busy=confirmation.status==='unknown';
        if(confirmation.status!=='selected'){
          if(confirmation.status==='notSent'&&!confirmation.sentToServer&&intact()&&await giveBack())
            return bookResult(input,'stopped');
          return failed();
        }
        active=ports.selection();selected=active.selected!==index;
        if(active.selected!==hand-36||active.source==='uncertain'||!intact())return failed();
      }
      if(!intact())return failed();
      busy=true;
      const result=await ports.withControls(context,async lease=>{
        sent=null;
        const receipt=await ports.save(plan,hand,context,lease,current);
        sent=receipt.sent;
        if(receipt.saved)pages=plan.pages.length;
        return receipt;
      });
      busy=false;sent=result.sent;
      if(!result.saved&&sent!==false)return bookResult(input,'unknown',sent,null,'unknown');
      if(result.saved){
        const entry=ports.snapshot().slots[hand];
        if(!entry||inventoryStackState(entry).stack!==result.saved)return failed();
        held={stack:result.saved,count:1};sequence=entry.source.sequence;
      }
      if(!intact()||!await giveBack())return failed();
      if(selected){
        busy=true;
        const restore=await ports.selectHotbar(index,context,intact);
        busy=restore.status==='unknown';
        if(restore.status!=='selected')return failed();
        active=ports.selection();
        if(active.selected!==index||active.source==='uncertain'||!intact())return failed();
        selected=false;
      }
      return result.saved?bookResult(input,null,sent,pages):bookResult(input,'stopped');
    }catch{return failed();}
  }
  return Object.freeze({prepare});
}

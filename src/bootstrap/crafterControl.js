import { createActionResult } from '../contracts/action-result.js';
import { crafterSettings, configureCrafter } from '../inventory/crafter.js';
import { pendingMenuChoice } from './menuChoiceReceipt.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/crafter.js').CrafterRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/crafter.js').Reason} Reason */
/** @typedef {NonNullable<ReturnType<import('./workstationAccess.js').WorkstationPorts['getDomain']>>} Domain */
/** @typedef {{request:Request,domain:Domain,stateId:number,changed:boolean}} Watch */

/** @param {Pick<import('./workstationAccess.js').WorkstationPorts,'getDomain'|'valid'> & {
 * transactions:Pick<ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>,'crafterGrid'|'workstationConfirmed'|'workstationProgress'>,
 * confirmClick:(click:import('../contracts/inventory-transaction.js').InventoryClickResult)=>void,
 * canAct:()=>boolean,sendChoice:import('../contracts/inventory-transaction.js').SendMenuChoice,
 * confirmChoice:(effect:object,revision:number)=>boolean}} ports */
export function createCrafterControl(ports){
  /** @type {Set<()=>void>} */const changes=new Set();
  /** @type {WeakMap<Context,ReturnType<typeof pendingMenuChoice>>} */const deferred=new WeakMap();
  /** @type {Watch|null} */let active=null;
  function observe(){for(const check of [...changes])check();}
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} rows */
  function observeBlocks(domain,rows){
    const watch=active;
    if(!watch||watch.domain!==domain)return;
    const {x,y,z}=watch.request;
    if(rows.some(({position:p,stateId})=>p.x===x&&p.y===y&&p.z===z&&stateId!==watch.stateId)){
      watch.changed=true;observe();
    }
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    if(active&&active.domain===domain&&x===Math.floor(active.request.x/16)&&z===Math.floor(active.request.z/16)){
      active.changed=true;observe();
    }
  }
  /** @param {Context} context @param {Cleanup} cleanup @param {(cleanup:Cleanup)=>boolean} valid */
  async function settle(context,cleanup,valid){
    const receipt=deferred.get(context);
    if(!receipt)return;
    deferred.delete(context);
    try{await receipt.settle(cleanup,valid);}finally{active=null;}
  }
  /** @param {Request} request @param {Context} context */
  function available({x,y,z},context){
    const value=ports.getDomain()?.worldPort.readBlock({x,y,z},context).value;
    const rule=value?.rule;
    return rule?.name==='minecraft:crafter'&&rule.properties.triggered==='false'&&rule.properties.crafting==='false'?rule.stateId:null;
  }
  /** @param {Request} request @param {Context} context @param {Lease} lease @param {Snapshot} initial
   * @param {()=>Snapshot|null} read */
  async function configure(request,context,lease,initial,read){
    const count=request.grid?.length??Object.keys(request.slots).length;
    /** @param {Reason} reason */
    const reject=reason=>createActionResult('unmet',{requestedSlots:count,matchedSlots:null,changedSlots:[],
      remainingSlots:null,sentToServer:false,access:'open',reason,message:null});
    const domain=ports.getDomain(),stateId=available(request,context);
    if(active||!domain||stateId===null)return reject('invalidLayout');
    const target=active={domain,stateId,request,changed:false};
    const valid=()=>!target.changed&&active===target&&domain===ports.getDomain()&&ports.canAct()&&
      ports.valid(context,lease)&&available(request,context)===stateId;
    let started=false;
    const snapshot=()=>{
      const now=read();
      if(target.changed||!now||now.windowRef!==initial.windowRef||now.windowId!==initial.windowId||
         now.generation!==initial.generation||now.scope!==initial.scope||now.lastFullSequence!==initial.lastFullSequence||
         !started&&(now.cursor!==initial.cursor||now.slots.some((entry,i)=>entry!==initial.slots[i])))return null;
      return now;
    };
    /** @param {()=>boolean} probe */
    function wait(probe){
      return new Promise(/** @param {(value:boolean)=>void} resolve */resolve=>{
        let cancel=()=>{},done=false;
        /** @param {boolean} success */
        function finish(success){
          if(done)return;
          done=true;cancel();changes.delete(check);context.signal.removeEventListener('abort',abort);resolve(success);
        }
        function abort(){finish(false);}
        function check(){
          try{if(!valid()||!snapshot())abort();else if(probe())finish(true);}catch{abort();}
        }
        cancel=context.clock.scheduleAt(context.deadlineMonoMs,abort);
        changes.add(check);context.signal.addEventListener('abort',abort,{once:true});check();
      });
    }
    /** @type {{late?:ReturnType<typeof pendingMenuChoice>}} */const receipt={};
    try{
      if(!await wait(()=>snapshot()?.properties?.length===10))return reject(context.clock.nowMonoMs()>=context.deadlineMonoMs?
        'expired':context.signal.aborted?'cancelled':'windowChanged');
      const view=snapshot();
      if(!view||!crafterSettings(view))return reject('inventoryUnavailable');
      started=true;
      const result=await configureCrafter(request,context,lease,view,{
        grid:input=>ports.transactions.crafterGrid(input,context,lease,{current:valid,confirm:ports.confirmClick}),
        snapshot,valid,wait,watch:check=>{changes.add(check);return ()=>{changes.delete(check);};},
        send:ports.sendChoice,confirm:ports.confirmChoice,
        defer:(effect,check,accepted)=>{
          if(receipt.late||deferred.has(context))throw new Error('自动合成器仍有未确认的开关。');
          receipt.late=pendingMenuChoice(context,changes,check,revision=>{
            if(domain!==ports.getDomain()||target.changed||!ports.canAct()||!ports.confirmChoice(effect,revision))return false;
            accepted();return true;
          });
          deferred.set(context,receipt.late);
        }
      });
      const data=()=>({...result.data(),access:'open'});
      const outcome=result.unknown?'unknown':result.reason===null?'achieved':result.data().sentToServer?'partial':'unmet';
      const stopped=context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':context.signal.aborted?'cancelled':null;
      const ref=view.windowRef;
      return createActionResult(outcome,data(),cleanup=>{
        if(receipt.late?.confirmed()&&cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)
          return createActionResult('partial',data());
        if(stopped&&ref&&request.grid&&result.unknown&&result.reason==='unconfirmed'&&
           ports.transactions.workstationConfirmed(context,ref,cleanup)){
          const slot=ports.transactions.workstationProgress(context,ref)?.confirmedGridClick;
          if(slot!==undefined){
            const facts=data(),changed=new Set(facts.changedSlots);
            if(slot<9)changed.add(slot);
            return createActionResult('partial',{...facts,changedSlots:[...changed].sort((a,b)=>a-b),
              reason:stopped,sentToServer:true});
          }
        }
        return createActionResult(outcome,data());
      });
    }finally{if(!receipt.late)active=null;}
  }
  return Object.freeze({available,configure,observe,observeBlocks,observeColumn,settle});
}
